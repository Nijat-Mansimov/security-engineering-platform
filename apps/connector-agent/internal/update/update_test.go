package update

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func signed(t *testing.T, priv ed25519.PrivateKey, artifact []byte, goos, goarch string) json.RawMessage {
	sum := sha256.Sum256(artifact)
	m := Manifest{Version: "1.2.3", OS: goos, Arch: goarch, SHA256: hex.EncodeToString(sum[:])}
	m.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(priv, m.SignedMessage()))
	raw, _ := json.Marshal(m)
	return raw
}

func TestVerifiedUpdate(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	artifact := []byte("new binary")
	m, err := Verify(signed(t, priv, artifact, "linux", "amd64"), pub, "linux", "amd64")
	if err != nil {
		t.Fatal(err)
	}
	exe := filepath.Join(t.TempDir(), "sep-connector")
	_ = os.WriteFile(exe, []byte("old"), 0o755)
	if err := Install(m, artifact, exe); !errors.Is(err, ErrRestartRequired) {
		t.Fatalf("install: %v", err)
	}
	got, _ := os.ReadFile(exe)
	if string(got) != "new binary" {
		t.Fatal("binary not replaced")
	}
}

func TestRejectsTamperingAndForeignKeys(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	otherPub, _, _ := ed25519.GenerateKey(rand.Reader)
	raw := signed(t, priv, []byte("bin"), "linux", "amd64")
	if _, err := Verify(raw, otherPub, "linux", "amd64"); err == nil {
		t.Fatal("foreign key accepted")
	}
	if _, err := Verify(raw, pub, "linux", "arm64"); err == nil {
		t.Fatal("wrong platform accepted")
	}
	var m map[string]any
	_ = json.Unmarshal(raw, &m)
	m["version"] = "9.9.9"
	tampered, _ := json.Marshal(m)
	if _, err := Verify(tampered, pub, "linux", "amd64"); err == nil {
		t.Fatal("tampered manifest accepted")
	}
	m2, _ := Verify(raw, pub, "linux", "amd64")
	exe := filepath.Join(t.TempDir(), "sep-connector")
	_ = os.WriteFile(exe, []byte("old"), 0o755)
	if err := Install(m2, []byte("evil"), exe); err == nil || errors.Is(err, ErrRestartRequired) {
		t.Fatal("digest mismatch accepted")
	}
	got, _ := os.ReadFile(exe)
	if string(got) != "old" {
		t.Fatal("binary replaced despite digest mismatch")
	}
}
