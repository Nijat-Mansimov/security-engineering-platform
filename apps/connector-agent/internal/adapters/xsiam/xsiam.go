// Package xsiam deploys rules as Cortex XSIAM correlation rules through the
// public API (same contract as the platform's TypeScript adapter).
package xsiam

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/sep/connector-agent/internal/adapters/common"
)

// Config is the non-secret configuration sent by the platform.
type Config struct {
	BaseURL       string `json:"baseUrl"`
	APIKeyID      string `json:"apiKeyId"`
	KeyType       string `json:"keyType"`
	Schedule      string `json:"schedule"`
	SearchWindow  string `json:"searchWindow"`
	Timezone      string `json:"timezone"`
	AlertCategory string `json:"alertCategory"`
}

// Adapter calls one XSIAM tenant API.
type Adapter struct {
	cfg  Config
	key  string
	http *http.Client
	base *url.URL
	now  func() time.Time
}

var severity = map[string]string{
	"INFORMATIONAL": "SEV_010_INFO", "LOW": "SEV_020_LOW", "MEDIUM": "SEV_030_MEDIUM",
	"HIGH": "SEV_040_HIGH", "CRITICAL": "SEV_050_CRITICAL",
}

// New validates configuration and builds the adapter.
func New(cfg Config, key, caFile string, allowHTTP bool) (*Adapter, error) {
	if cfg.APIKeyID == "" {
		return nil, &common.Error{Code: "integration.config_invalid"}
	}
	if cfg.KeyType == "" {
		cfg.KeyType = "advanced"
	}
	if cfg.Schedule == "" {
		cfg.Schedule = "10 minutes"
	}
	if cfg.SearchWindow == "" {
		cfg.SearchWindow = "20 minutes"
	}
	if cfg.Timezone == "" {
		cfg.Timezone = "UTC"
	}
	if cfg.AlertCategory == "" {
		cfg.AlertCategory = "OTHER"
	}
	client, base, err := common.HTTPClient(cfg.BaseURL, caFile, allowHTTP)
	if err != nil {
		return nil, err
	}
	return &Adapter{cfg: cfg, key: key, http: client, base: base, now: time.Now}, nil
}

// Name returns the correlation rule name for a rule id.
func Name(uid string) string { return "SEP-" + uid }

func (a *Adapter) headers(req *http.Request) error {
	req.Header.Set("x-xdr-auth-id", a.cfg.APIKeyID)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if a.cfg.KeyType == "standard" {
		req.Header.Set("Authorization", a.key)
		return nil
	}
	nonceBytes := make([]byte, 32)
	if _, err := rand.Read(nonceBytes); err != nil {
		return err
	}
	nonce := hex.EncodeToString(nonceBytes)
	timestamp := strconv.FormatInt(a.now().UnixMilli(), 10)
	sum := sha256.Sum256([]byte(a.key + nonce + timestamp))
	req.Header.Set("x-xdr-nonce", nonce)
	req.Header.Set("x-xdr-timestamp", timestamp)
	req.Header.Set("Authorization", hex.EncodeToString(sum[:]))
	return nil
}

func (a *Adapter) post(ctx context.Context, path string, body any) (int, []byte, error) {
	data, err := json.Marshal(body)
	if err != nil {
		return 0, nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.base.String()+"/"+path, bytes.NewReader(data))
	if err != nil {
		return 0, nil, err
	}
	if err := a.headers(req); err != nil {
		return 0, nil, err
	}
	res, err := a.http.Do(req)
	if err != nil {
		return 0, nil, common.Transport(err)
	}
	defer res.Body.Close()
	out, err := common.ReadBody(res)
	return res.StatusCode, out, err
}

type remoteRule struct {
	RuleID    json.RawMessage `json:"rule_id"`
	Name      string          `json:"name"`
	XQLQuery  string          `json:"xql_query"`
	IsEnabled *bool           `json:"is_enabled"`
}

func idString(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	var n json.Number
	if json.Unmarshal(raw, &n) == nil {
		return n.String()
	}
	return ""
}

func (a *Adapter) find(ctx context.Context, name string) (*remoteRule, error) {
	status, body, err := a.post(ctx, "public_api/v1/correlations/get", map[string]any{
		"request_data": map[string]any{
			"filters":     []map[string]any{{"field": "name", "operator": "EQ", "value": name}},
			"search_from": 0,
			"search_to":   100,
		},
	})
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, common.ForStatus(status)
	}
	var parsed struct {
		Reply struct {
			Objects []remoteRule `json:"objects"`
		} `json:"reply"`
	}
	if json.Unmarshal(body, &parsed) != nil {
		return nil, &common.Error{Code: "integration.invalid_response"}
	}
	for i := range parsed.Reply.Objects {
		if parsed.Reply.Objects[i].Name == name {
			return &parsed.Reply.Objects[i], nil
		}
	}
	return nil, nil
}

// Health checks connectivity and authentication.
func (a *Adapter) Health(ctx context.Context) error {
	_, err := a.find(ctx, "__sep_health_check__")
	return err
}

// Deploy inserts or updates the correlation rule.
func (a *Adapter) Deploy(ctx context.Context, rule common.Rule) (string, string, error) {
	if rule.Dialect != "cortex-xsiam:xql" {
		return "", "", &common.Error{Code: "integration.dialect_unsupported"}
	}
	name := Name(rule.UID)
	existing, err := a.find(ctx, name)
	if err != nil {
		return "", "", err
	}
	sev := "SEV_030_MEDIUM"
	if rule.Severity != nil {
		if s, ok := severity[*rule.Severity]; ok {
			sev = s
		}
	}
	alertDescription := rule.Name
	if rule.Description != nil && *rule.Description != "" {
		alertDescription = *rule.Description
	}
	if len(alertDescription) > 2000 {
		alertDescription = alertDescription[:2000]
	}
	object := map[string]any{
		"name": name, "severity": sev, "xql_query": rule.Query, "is_enabled": true,
		"description": common.Describe(rule), "alert_name": rule.Name, "alert_category": a.cfg.AlertCategory,
		"alert_description": alertDescription, "execution_mode": "SCHEDULED", "search_window": a.cfg.SearchWindow,
		"simple_schedule": a.cfg.Schedule, "timezone": a.cfg.Timezone, "dataset": "alerts", "action": "ALERTS",
		"mapping_strategy": "AUTO",
	}
	if existing != nil {
		object["rule_id"] = existing.RuleID
	}
	status, body, err := a.post(ctx, "public_api/v1/correlations/insert", map[string]any{"request_data": []any{object}})
	if err != nil {
		return "", "", err
	}
	if status == http.StatusBadRequest {
		return "", "", &common.Error{Code: "integration.rule_invalid"}
	}
	if status != http.StatusOK {
		return "", "", common.ForStatus(status)
	}
	var parsed struct {
		Reply struct {
			Added []struct {
				ID json.RawMessage `json:"id"`
			} `json:"added_objects"`
			Updated []struct {
				ID json.RawMessage `json:"id"`
			} `json:"updated_objects"`
			Errors []json.RawMessage `json:"errors"`
		} `json:"reply"`
	}
	if json.Unmarshal(body, &parsed) != nil {
		return "", "", &common.Error{Code: "integration.invalid_response"}
	}
	if len(parsed.Reply.Errors) > 0 {
		return "", "", &common.Error{Code: "integration.rule_invalid"}
	}
	if existing != nil {
		return idString(existing.RuleID), "updated", nil
	}
	if len(parsed.Reply.Added) > 0 {
		return idString(parsed.Reply.Added[0].ID), "created", nil
	}
	if len(parsed.Reply.Updated) > 0 {
		return idString(parsed.Reply.Updated[0].ID), "updated", nil
	}
	return "", "", &common.Error{Code: "integration.invalid_response"}
}

// Delete removes the correlation rule; absent is not an error.
func (a *Adapter) Delete(ctx context.Context, uid string) (bool, error) {
	existing, err := a.find(ctx, Name(uid))
	if err != nil || existing == nil {
		return false, err
	}
	status, _, err := a.post(ctx, "public_api/v1/correlations/delete", map[string]any{
		"request_data": map[string]any{
			"filters": []map[string]any{{"field": "rule_id", "operator": "EQ", "value": []json.RawMessage{existing.RuleID}}},
		},
	})
	if err != nil {
		return false, err
	}
	if status != http.StatusOK {
		return false, common.ForStatus(status)
	}
	return true, nil
}

// Status reports whether the correlation rule exists and matches.
func (a *Adapter) Status(ctx context.Context, uid string, expected *common.Rule) (common.RuleStatus, string, error) {
	existing, err := a.find(ctx, Name(uid))
	if err != nil {
		return common.RuleStatus{}, "", err
	}
	if existing == nil {
		return common.RuleStatus{Exists: false}, "", nil
	}
	result := common.RuleStatus{Exists: true, Enabled: existing.IsEnabled}
	if expected != nil {
		match := common.NormalizeQuery(existing.XQLQuery) == common.NormalizeQuery(expected.Query)
		result.ContentMatches = &match
	}
	return result, idString(existing.RuleID), nil
}
