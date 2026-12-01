// Package splunk deploys rules as scheduled saved searches through the
// Splunk REST API (same contract as the platform's TypeScript adapter).
package splunk

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"

	"github.com/sep/connector-agent/internal/adapters/common"
)

// Config is the non-secret configuration sent by the platform.
type Config struct {
	BaseURL      string `json:"baseUrl"`
	App          string `json:"app"`
	Owner        string `json:"owner"`
	CronSchedule string `json:"cronSchedule"`
	EarliestTime string `json:"earliestTime"`
	LatestTime   string `json:"latestTime"`
}

// Adapter calls one Splunk management endpoint.
type Adapter struct {
	cfg   Config
	token string
	http  *http.Client
	base  *url.URL
}

var severity = map[string]string{"INFORMATIONAL": "2", "LOW": "3", "MEDIUM": "4", "HIGH": "5", "CRITICAL": "6"}

// New validates the configuration and builds the adapter.
func New(cfg Config, token, caFile string, allowHTTP bool) (*Adapter, error) {
	if cfg.App == "" {
		cfg.App = "search"
	}
	if cfg.Owner == "" {
		cfg.Owner = "nobody"
	}
	if cfg.CronSchedule == "" {
		cfg.CronSchedule = "*/15 * * * *"
	}
	if cfg.EarliestTime == "" {
		cfg.EarliestTime = "-20m"
	}
	if cfg.LatestTime == "" {
		cfg.LatestTime = "now"
	}
	client, base, err := common.HTTPClient(cfg.BaseURL, caFile, allowHTTP)
	if err != nil {
		return nil, err
	}
	return &Adapter{cfg: cfg, token: token, http: client, base: base}, nil
}

// Name returns the saved-search name for a rule id.
func Name(uid string) string { return "SEP-" + uid }

// SearchString prefixes "search" unless the query starts with a command.
func SearchString(q string) string {
	t := strings.TrimSpace(q)
	if strings.HasPrefix(t, "|") || strings.HasPrefix(strings.ToLower(t), "search ") {
		return t
	}
	return "search " + t
}

func (a *Adapter) endpoint(path string, query url.Values) string {
	if query == nil {
		query = url.Values{}
	}
	query.Set("output_mode", "json")
	return a.base.String() + "/" + path + "?" + query.Encode()
}

func (a *Adapter) savedSearches(name string) string {
	p := "servicesNS/" + url.PathEscape(a.cfg.Owner) + "/" + url.PathEscape(a.cfg.App) + "/saved/searches"
	if name != "" {
		p += "/" + url.PathEscape(name)
	}
	return p
}

func (a *Adapter) send(ctx context.Context, method, target string, form url.Values) (int, []byte, error) {
	var body *strings.Reader
	if form != nil {
		body = strings.NewReader(form.Encode())
	} else {
		body = strings.NewReader("")
	}
	req, err := http.NewRequestWithContext(ctx, method, target, body)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Authorization", "Bearer "+a.token)
	req.Header.Set("Accept", "application/json")
	if form != nil {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	res, err := a.http.Do(req)
	if err != nil {
		return 0, nil, common.Transport(err)
	}
	defer res.Body.Close()
	data, err := common.ReadBody(res)
	return res.StatusCode, data, err
}

// Health checks connectivity and authentication.
func (a *Adapter) Health(ctx context.Context) error {
	status, _, err := a.send(ctx, http.MethodGet, a.endpoint("services/server/info", nil), nil)
	if err != nil {
		return err
	}
	if status != http.StatusOK {
		return common.ForStatus(status)
	}
	return nil
}

// Validate parses the query without running it.
func (a *Adapter) Validate(ctx context.Context, rule common.Rule) (bool, []string, error) {
	q := url.Values{"q": {SearchString(rule.Query)}, "parse_only": {"t"}}
	status, body, err := a.send(ctx, http.MethodGet, a.endpoint("services/search/parser", q), nil)
	if err != nil {
		return false, nil, err
	}
	switch status {
	case http.StatusOK:
		return true, nil, nil
	case http.StatusBadRequest:
		var parsed struct {
			Messages []struct {
				Text string `json:"text"`
			} `json:"messages"`
		}
		_ = json.Unmarshal(body, &parsed)
		var messages []string
		for i, m := range parsed.Messages {
			if i == 10 {
				break
			}
			if len(m.Text) > 500 {
				m.Text = m.Text[:500]
			}
			messages = append(messages, m.Text)
		}
		return false, messages, nil
	default:
		return false, nil, common.ForStatus(status)
	}
}

// Deploy creates or updates the saved search.
func (a *Adapter) Deploy(ctx context.Context, rule common.Rule) (string, string, error) {
	if rule.Dialect != "splunk:spl" {
		return "", "", &common.Error{Code: "integration.dialect_unsupported"}
	}
	name := Name(rule.UID)
	status, _, err := a.send(ctx, http.MethodGet, a.endpoint(a.savedSearches(name), nil), nil)
	if err != nil {
		return "", "", err
	}
	if status != http.StatusOK && status != http.StatusNotFound {
		return "", "", common.ForStatus(status)
	}
	sev := "4"
	if rule.Severity != nil {
		if s, ok := severity[*rule.Severity]; ok {
			sev = s
		}
	}
	form := url.Values{
		"search":                 {SearchString(rule.Query)},
		"description":            {common.Describe(rule)},
		"cron_schedule":          {a.cfg.CronSchedule},
		"is_scheduled":           {"1"},
		"disabled":               {"0"},
		"dispatch.earliest_time": {a.cfg.EarliestTime},
		"dispatch.latest_time":   {a.cfg.LatestTime},
		"alert_type":             {"number of events"},
		"alert_comparator":       {"greater than"},
		"alert_threshold":        {"0"},
		"alert.track":            {"1"},
		"alert.severity":         {sev},
	}
	target := a.savedSearches(name)
	outcome := "updated"
	if status == http.StatusNotFound {
		form.Set("name", name)
		target = a.savedSearches("")
		outcome = "created"
	}
	status, _, err = a.send(ctx, http.MethodPost, a.endpoint(target, nil), form)
	if err != nil {
		return "", "", err
	}
	if status == http.StatusBadRequest {
		return "", "", &common.Error{Code: "integration.rule_invalid"}
	}
	if status != http.StatusOK && status != http.StatusCreated {
		return "", "", common.ForStatus(status)
	}
	return name, outcome, nil
}

// Delete removes the saved search; absent is not an error.
func (a *Adapter) Delete(ctx context.Context, uid string) (bool, error) {
	status, _, err := a.send(ctx, http.MethodDelete, a.endpoint(a.savedSearches(Name(uid)), nil), nil)
	if err != nil {
		return false, err
	}
	switch status {
	case http.StatusOK:
		return true, nil
	case http.StatusNotFound:
		return false, nil
	default:
		return false, common.ForStatus(status)
	}
}

// Status reports whether the saved search exists and matches.
func (a *Adapter) Status(ctx context.Context, uid string, expected *common.Rule) (common.RuleStatus, string, error) {
	name := Name(uid)
	status, body, err := a.send(ctx, http.MethodGet, a.endpoint(a.savedSearches(name), nil), nil)
	if err != nil {
		return common.RuleStatus{}, "", err
	}
	if status == http.StatusNotFound {
		return common.RuleStatus{Exists: false}, "", nil
	}
	if status != http.StatusOK {
		return common.RuleStatus{}, "", common.ForStatus(status)
	}
	var parsed struct {
		Entry []struct {
			Content map[string]any `json:"content"`
		} `json:"entry"`
	}
	if json.Unmarshal(body, &parsed) != nil || len(parsed.Entry) == 0 {
		return common.RuleStatus{}, "", &common.Error{Code: "integration.invalid_response"}
	}
	content := parsed.Entry[0].Content
	enabled := !truthy(content["disabled"]) && truthy(content["is_scheduled"])
	result := common.RuleStatus{Exists: true, Enabled: &enabled}
	if expected != nil {
		search, _ := content["search"].(string)
		match := common.NormalizeQuery(search) == common.NormalizeQuery(SearchString(expected.Query))
		result.ContentMatches = &match
	}
	return result, name, nil
}

func truthy(v any) bool {
	switch t := v.(type) {
	case bool:
		return t
	case float64:
		return t == 1
	case string:
		return t == "1" || t == "true"
	}
	return false
}
