package config

import (
	"os"
	"path/filepath"
	"testing"
)

func env(m map[string]string) func(string) string { return func(k string) string { return m[k] } }

func TestRequiresHTTPSGateway(t *testing.T) {
	if _, err := Load(env(map[string]string{"SEP_GATEWAY_URL": "http://gw"})); err == nil {
		t.Fatal("http gateway accepted")
	}
	if _, err := Load(env(map[string]string{"SEP_GATEWAY_URL": "https://gw:8443"})); err != nil {
		t.Fatal(err)
	}
}

func TestCredentialsFilePermissionsAndShape(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "creds.json")
	content := `{"integrations":[{"id":"11111111-1111-4111-8111-111111111111","provider":"splunk","secret":"s"}]}`
	_ = os.WriteFile(path, []byte(content), 0o644)
	base := map[string]string{"SEP_GATEWAY_URL": "https://gw", "SEP_CREDENTIALS_FILE": path}
	if _, err := Load(env(base)); err == nil {
		t.Fatal("world-readable credentials accepted")
	}
	_ = os.Chmod(path, 0o600)
	cfg, err := Load(env(base))
	if err != nil || cfg.Integrations["11111111-1111-4111-8111-111111111111"].Secret != "s" {
		t.Fatalf("load: %v", err)
	}
	_ = os.WriteFile(path, []byte(`{"integrations":[{"id":"x","provider":"splunk","secret":"s"}]}`), 0o600)
	if _, err := Load(env(base)); err == nil {
		t.Fatal("invalid id accepted")
	}
	_ = os.WriteFile(path, []byte(`{"integrations":[],"command":"rm -rf /"}`), 0o600)
	if _, err := Load(env(base)); err == nil {
		t.Fatal("unknown fields accepted")
	}
}
