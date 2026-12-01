package xsiam

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/sep/connector-agent/internal/adapters/common"
)

const key = "fake-xsiam-key"

func TestAdvancedAuthAndUpsert(t *testing.T) {
	var stored map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		nonce, ts := r.Header.Get("x-xdr-nonce"), r.Header.Get("x-xdr-timestamp")
		sum := sha256.Sum256([]byte(key + nonce + ts))
		if r.Header.Get("x-xdr-auth-id") != "7" || r.Header.Get("Authorization") != hex.EncodeToString(sum[:]) {
			w.WriteHeader(401)
			return
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		switch {
		case strings.HasSuffix(r.URL.Path, "/get"):
			objects := []any{}
			if stored != nil {
				objects = append(objects, stored)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"reply": map[string]any{"objects": objects}})
		case strings.HasSuffix(r.URL.Path, "/insert"):
			obj := body["request_data"].([]any)[0].(map[string]any)
			created := obj["rule_id"] == nil
			obj["rule_id"] = 42
			stored = obj
			if created {
				_ = json.NewEncoder(w).Encode(map[string]any{"reply": map[string]any{"added_objects": []any{map[string]any{"id": 42}}}})
			} else {
				_ = json.NewEncoder(w).Encode(map[string]any{"reply": map[string]any{"updated_objects": []any{map[string]any{"id": 42}}}})
			}
		}
	}))
	defer srv.Close()
	a, err := New(Config{BaseURL: srv.URL, APIKeyID: "7"}, key, "", true)
	if err != nil {
		t.Fatal(err)
	}
	a.now = func() time.Time { return time.UnixMilli(1_700_000_000_000) }
	sev := "HIGH"
	rule := common.Rule{UID: "x-1", Name: "n", Severity: &sev, Dialect: "cortex-xsiam:xql", Query: "dataset = xdr_data", CommitSha: strings.Repeat("b", 40)}
	if id, outcome, err := a.Deploy(context.Background(), rule); err != nil || id != "42" || outcome != "created" {
		t.Fatalf("create: %v %s %s", err, id, outcome)
	}
	if stored["severity"] != "SEV_040_HIGH" || stored["name"] != "SEP-x-1" {
		t.Fatalf("unexpected object %v", stored)
	}
	if _, outcome, err := a.Deploy(context.Background(), rule); err != nil || outcome != "updated" {
		t.Fatalf("update: %v %s", err, outcome)
	}
	status, id, err := a.Status(context.Background(), "x-1", &rule)
	if err != nil || !status.Exists || !*status.ContentMatches || id != "42" {
		t.Fatalf("status: %v %+v %s", err, status, id)
	}
	if _, _, err := a.Deploy(context.Background(), common.Rule{UID: "x-2", Dialect: "splunk:spl"}); err == nil {
		t.Fatal("foreign dialect accepted")
	}
}
