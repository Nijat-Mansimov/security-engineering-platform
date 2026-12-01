package splunk

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/sep/connector-agent/internal/adapters/common"
)

const token = "fake-token-123"

func TestDeployCreatesThenUpdatesAndVerifies(t *testing.T) {
	stored := map[string]string{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+token {
			w.WriteHeader(401)
			return
		}
		name := strings.TrimPrefix(r.URL.Path, "/servicesNS/nobody/search/saved/searches")
		name = strings.TrimPrefix(name, "/")
		switch {
		case r.Method == http.MethodGet && name != "":
			q, ok := stored[name]
			if !ok {
				w.WriteHeader(404)
				return
			}
			io.WriteString(w, `{"entry":[{"name":"`+name+`","content":{"search":`+quote(q)+`,"disabled":false,"is_scheduled":true}}]}`)
		case r.Method == http.MethodPost:
			body, _ := io.ReadAll(r.Body)
			form, _ := url.ParseQuery(string(body))
			if name == "" {
				name = form.Get("name")
				w.WriteHeader(201)
			}
			stored[name] = form.Get("search")
		}
	}))
	defer srv.Close()
	a, err := New(Config{BaseURL: srv.URL}, token, "", true)
	if err != nil {
		t.Fatal(err)
	}
	rule := common.Rule{UID: "win-001", Name: "n", Dialect: "splunk:spl", Query: "index=main x=1", CommitSha: strings.Repeat("a", 40)}
	id, outcome, err := a.Deploy(context.Background(), rule)
	if err != nil || id != "SEP-win-001" || outcome != "created" {
		t.Fatalf("create: %v %s %s", err, id, outcome)
	}
	if _, outcome, _ = a.Deploy(context.Background(), rule); outcome != "updated" {
		t.Fatalf("second deploy should update, got %s", outcome)
	}
	status, _, err := a.Status(context.Background(), "win-001", &rule)
	if err != nil || !status.Exists || !*status.ContentMatches || !*status.Enabled {
		t.Fatalf("status: %v %+v", err, status)
	}
	wrong, _ := New(Config{BaseURL: srv.URL}, "wrong", "", true)
	if err := wrong.Health(context.Background()); err == nil || !strings.Contains(err.Error(), "auth_failed") {
		t.Fatalf("expected auth failure, got %v", err)
	}
}

func TestRequiresHTTPSUnlessAllowed(t *testing.T) {
	if _, err := New(Config{BaseURL: "http://splunk:8089"}, token, "", false); err == nil {
		t.Fatal("plain http accepted")
	}
	if _, err := New(Config{BaseURL: "https://user:pw@splunk:8089"}, token, "", false); err == nil {
		t.Fatal("URL credentials accepted")
	}
}

func quote(s string) string {
	return `"` + strings.ReplaceAll(strings.ReplaceAll(s, `\`, `\\`), `"`, `\"`) + `"`
}
