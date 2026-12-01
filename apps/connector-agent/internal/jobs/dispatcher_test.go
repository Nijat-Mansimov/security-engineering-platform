package jobs

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/sep/connector-agent/internal/adapters/common"
	"github.com/sep/connector-agent/internal/config"
	"github.com/sep/connector-agent/internal/gateway"
)

const integrationID = "11111111-1111-4111-8111-111111111111"
const secret = "fake-splunk-token-value"

type fakeTarget struct {
	deployed []common.Rule
	deleted  []string
	healthy  error
}

func (f *fakeTarget) Health(context.Context) error { return f.healthy }
func (f *fakeTarget) Deploy(_ context.Context, r common.Rule) (string, string, error) {
	f.deployed = append(f.deployed, r)
	return "SEP-" + r.UID, "created", nil
}
func (f *fakeTarget) Delete(_ context.Context, uid string) (bool, error) {
	f.deleted = append(f.deleted, uid)
	return true, nil
}
func (f *fakeTarget) Status(_ context.Context, _ string, expected *common.Rule) (common.RuleStatus, string, error) {
	match := true
	if expected == nil {
		return common.RuleStatus{Exists: false}, "", nil
	}
	return common.RuleStatus{Exists: true, ContentMatches: &match}, "x", nil
}

func dispatcher(target *fakeTarget) *Dispatcher {
	return &Dispatcher{
		Integrations: map[string]config.Integration{integrationID: {ID: integrationID, Provider: "splunk", Secret: secret}},
		NewTarget:    func(config.Integration, json.RawMessage) (Target, error) { return target, nil },
	}
}

func job(kind string, provider string) gateway.Job {
	payload, _ := json.Marshal(map[string]any{
		"integration": map[string]any{"id": integrationID, "provider": provider, "config": map[string]any{"baseUrl": "https://s:8089"}},
		"rule":        map[string]any{"uid": "win-001", "name": "n", "dialect": "splunk:spl", "query": "index=main", "commitSha": strings.Repeat("a", 40)},
	})
	return gateway.Job{ID: "j", Type: kind, IntegrationID: integrationID, Payload: payload}
}

func TestRefusesUnknownJobTypes(t *testing.T) {
	for _, kind := range []string{"SHELL", "EXEC", "rule_deploy", "", "RUN_COMMAND"} {
		r := dispatcher(&fakeTarget{}).Run(context.Background(), job(kind, "splunk"))
		if r.Status != "failed" || *r.ErrorCode != "connector.job_type_not_allowed" {
			t.Fatalf("%q: %+v", kind, r)
		}
	}
}

func TestRequiresLocallyConfiguredIntegration(t *testing.T) {
	d := dispatcher(&fakeTarget{})
	r := d.Run(context.Background(), job(RuleDeploy, "cortex-xsiam"))
	if *r.ErrorCode != "connector.integration_not_configured" {
		t.Fatalf("provider mismatch accepted: %+v", r)
	}
	other := job(RuleDeploy, "splunk")
	other.IntegrationID = "22222222-2222-4222-8222-222222222222"
	if r := d.Run(context.Background(), other); *r.ErrorCode != "connector.payload_invalid" {
		t.Fatalf("integration id mismatch accepted: %+v", r)
	}
}

func TestDeployReportsVerifiedStatusWithoutSecrets(t *testing.T) {
	target := &fakeTarget{}
	r := dispatcher(target).Run(context.Background(), job(RuleDeploy, "splunk"))
	if r.Status != "succeeded" || *r.ExternalID != "SEP-win-001" || !r.RuleStatus.Exists || !*r.RuleStatus.ContentMatches {
		t.Fatalf("unexpected result %+v", r)
	}
	encoded, _ := json.Marshal(r)
	if strings.Contains(string(encoded), secret) {
		t.Fatal("result contains the credential")
	}
	if len(target.deployed) != 1 || target.deployed[0].Query != "index=main" {
		t.Fatalf("deploy not called correctly: %+v", target.deployed)
	}
}

func TestDeleteAndHealth(t *testing.T) {
	target := &fakeTarget{healthy: &common.Error{Code: "integration.auth_failed"}}
	d := dispatcher(target)
	if r := d.Run(context.Background(), job(RuleDelete, "splunk")); r.Status != "succeeded" || *r.Outcome != "deleted" || r.RuleStatus.Exists {
		t.Fatalf("delete: %+v", r)
	}
	r := d.Run(context.Background(), job(IntegrationHealth, "splunk"))
	if r.Health == nil || r.Health.Healthy || *r.Health.ErrorCode != "integration.auth_failed" {
		t.Fatalf("health: %+v", r)
	}
}

func TestRejectsUnsafeRuleIDs(t *testing.T) {
	j := job(RuleDeploy, "splunk")
	j.Payload = []byte(strings.Replace(string(j.Payload), "win-001", "../../etc", 1))
	if r := dispatcher(&fakeTarget{}).Run(context.Background(), j); *r.ErrorCode != "connector.payload_invalid" {
		t.Fatalf("unsafe uid accepted: %+v", r)
	}
}
