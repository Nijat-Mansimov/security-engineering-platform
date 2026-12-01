// Package jobs executes leased jobs. The set of job types is closed: a fixed
// switch over allow-listed operations. There is no code path that runs a
// command, script or arbitrary request supplied by the platform.
package jobs

import (
	"context"
	"encoding/json"

	"github.com/sep/connector-agent/internal/adapters/common"
	"github.com/sep/connector-agent/internal/adapters/splunk"
	"github.com/sep/connector-agent/internal/adapters/xsiam"
	"github.com/sep/connector-agent/internal/config"
	"github.com/sep/connector-agent/internal/gateway"
)

// Allowed job types (ADR-0016).
const (
	RuleValidate      = "RULE_VALIDATE"
	RuleDeploy        = "RULE_DEPLOY"
	RuleDelete        = "RULE_DELETE"
	RuleStatus        = "RULE_STATUS"
	IntegrationHealth = "INTEGRATION_HEALTH"
)

// Result mirrors the gateway's job result schema.
type Result struct {
	Status     string             `json:"status"`
	ErrorCode  *string            `json:"errorCode,omitempty"`
	Retryable  bool               `json:"retryable,omitempty"`
	ExternalID *string            `json:"externalId,omitempty"`
	Outcome    *string            `json:"outcome,omitempty"`
	RuleStatus *common.RuleStatus `json:"ruleStatus,omitempty"`
	Validation *Validation        `json:"validation,omitempty"`
	Health     *Health            `json:"health,omitempty"`
}

type Validation struct {
	Valid    bool     `json:"valid"`
	Messages []string `json:"messages"`
}

type Health struct {
	Healthy   bool    `json:"healthy"`
	ErrorCode *string `json:"errorCode"`
}

type payload struct {
	Integration struct {
		ID       string          `json:"id"`
		Provider string          `json:"provider"`
		Config   json.RawMessage `json:"config"`
	} `json:"integration"`
	Rule *common.Rule `json:"rule"`
}

// Target is what the dispatcher needs from a vendor adapter.
type Target interface {
	Health(ctx context.Context) error
	Deploy(ctx context.Context, rule common.Rule) (string, string, error)
	Delete(ctx context.Context, uid string) (bool, error)
	Status(ctx context.Context, uid string, expected *common.Rule) (common.RuleStatus, string, error)
}

type validator interface {
	Validate(ctx context.Context, rule common.Rule) (bool, []string, error)
}

// Dispatcher resolves local credentials and runs allow-listed operations.
type Dispatcher struct {
	Integrations map[string]config.Integration
	// NewTarget is replaceable in tests.
	NewTarget func(local config.Integration, platformConfig json.RawMessage) (Target, error)
}

// NewDispatcher wires the real adapters.
func NewDispatcher(integrations map[string]config.Integration) *Dispatcher {
	return &Dispatcher{Integrations: integrations, NewTarget: BuildTarget}
}

// BuildTarget creates the adapter for a locally configured integration.
func BuildTarget(local config.Integration, platformConfig json.RawMessage) (Target, error) {
	switch local.Provider {
	case "splunk":
		var cfg splunk.Config
		if len(platformConfig) > 0 && json.Unmarshal(platformConfig, &cfg) != nil {
			return nil, &common.Error{Code: "integration.config_invalid"}
		}
		if local.BaseURL != "" {
			cfg.BaseURL = local.BaseURL
		}
		return splunk.New(cfg, local.Secret, local.CACertFile, local.AllowInsecureHTTP)
	case "cortex-xsiam":
		var cfg xsiam.Config
		if len(platformConfig) > 0 && json.Unmarshal(platformConfig, &cfg) != nil {
			return nil, &common.Error{Code: "integration.config_invalid"}
		}
		if local.BaseURL != "" {
			cfg.BaseURL = local.BaseURL
		}
		if local.APIKeyID != "" {
			cfg.APIKeyID = local.APIKeyID
		}
		return xsiam.New(cfg, local.Secret, local.CACertFile, local.AllowInsecureHTTP)
	}
	return nil, &common.Error{Code: "connector.provider_unsupported"}
}

func failed(code string, retryable bool) Result {
	c := code
	return Result{Status: "failed", ErrorCode: &c, Retryable: retryable}
}

func failedFrom(err error) Result {
	code, retryable := common.Classify(err)
	return failed(code, retryable)
}

// Run executes one job. Unknown types are refused, never interpreted.
func (d *Dispatcher) Run(ctx context.Context, job gateway.Job) Result {
	switch job.Type {
	case RuleValidate, RuleDeploy, RuleDelete, RuleStatus, IntegrationHealth:
	default:
		return failed("connector.job_type_not_allowed", false)
	}
	var p payload
	if err := json.Unmarshal(job.Payload, &p); err != nil {
		return failed("connector.payload_invalid", false)
	}
	if p.Integration.ID == "" || p.Integration.ID != job.IntegrationID {
		return failed("connector.payload_invalid", false)
	}
	local, ok := d.Integrations[p.Integration.ID]
	if !ok || local.Provider != p.Integration.Provider {
		return failed("connector.integration_not_configured", false)
	}
	target, err := d.NewTarget(local, p.Integration.Config)
	if err != nil {
		return failedFrom(err)
	}
	if job.Type == IntegrationHealth {
		if err := target.Health(ctx); err != nil {
			code, _ := common.Classify(err)
			return Result{Status: "succeeded", Health: &Health{Healthy: false, ErrorCode: &code}}
		}
		return Result{Status: "succeeded", Health: &Health{Healthy: true}}
	}
	if p.Rule == nil || !common.ValidUID(p.Rule.UID) {
		return failed("connector.payload_invalid", false)
	}
	rule := *p.Rule
	switch job.Type {
	case RuleValidate:
		v, ok := target.(validator)
		if !ok {
			return failed("integration.capability_missing", false)
		}
		valid, messages, err := v.Validate(ctx, rule)
		if err != nil {
			return failedFrom(err)
		}
		return Result{Status: "succeeded", Validation: &Validation{Valid: valid, Messages: messages}}
	case RuleDeploy:
		if v, ok := target.(validator); ok {
			valid, _, err := v.Validate(ctx, rule)
			if err != nil {
				return failedFrom(err)
			}
			if !valid {
				return failed("integration.rule_invalid", false)
			}
		}
		externalID, outcome, err := target.Deploy(ctx, rule)
		if err != nil {
			return failedFrom(err)
		}
		status, _, err := target.Status(ctx, rule.UID, &rule)
		if err != nil {
			return failedFrom(err)
		}
		return Result{Status: "succeeded", ExternalID: &externalID, Outcome: &outcome, RuleStatus: &status}
	case RuleDelete:
		deleted, err := target.Delete(ctx, rule.UID)
		if err != nil {
			return failedFrom(err)
		}
		outcome := "absent"
		if deleted {
			outcome = "deleted"
		}
		status, _, err := target.Status(ctx, rule.UID, nil)
		if err != nil {
			return failedFrom(err)
		}
		return Result{Status: "succeeded", Outcome: &outcome, RuleStatus: &status}
	case RuleStatus:
		status, externalID, err := target.Status(ctx, rule.UID, &rule)
		if err != nil {
			return failedFrom(err)
		}
		return Result{Status: "succeeded", ExternalID: &externalID, RuleStatus: &status}
	}
	return failed("connector.job_type_not_allowed", false)
}
