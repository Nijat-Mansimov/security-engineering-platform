// Package update implements verified self-updates: the manifest must carry a
// valid Ed25519 signature from the release key configured at install time,
// and the downloaded binary must match the signed SHA-256.
package update

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
)

// Manifest describes one release artifact.
type Manifest struct {
	Version   string `json:"version"`
	OS        string `json:"os"`
	Arch      string `json:"arch"`
	SHA256    string `json:"sha256"`
	Signature string `json:"signature"`
}

var (
	versionRE = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+([.+-][0-9A-Za-z.-]{1,32})?$`)
	hexRE     = regexp.MustCompile(`^[0-9a-f]{64}$`)
	// ErrRestartRequired tells the caller to exit so the supervisor restarts the new binary.
	ErrRestartRequired = errors.New("update installed; restart required")
)

// SignedMessage is the exact byte string the release key signs.
func (m Manifest) SignedMessage() []byte {
	return []byte(fmt.Sprintf("sep-connector-update\n%s\n%s\n%s\n%s", m.Version, m.OS, m.Arch, m.SHA256))
}

// ParsePublicKey decodes a base64 Ed25519 public key.
func ParsePublicKey(b64 string) (ed25519.PublicKey, error) {
	raw, err := base64.StdEncoding.DecodeString(b64)
	if err != nil || len(raw) != ed25519.PublicKeySize {
		return nil, errors.New("update public key must be a base64 Ed25519 key")
	}
	return ed25519.PublicKey(raw), nil
}

// Verify checks format, platform and signature.
func Verify(raw json.RawMessage, key ed25519.PublicKey, goos, goarch string) (*Manifest, error) {
	var m Manifest
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&m); err != nil {
		return nil, errors.New("update manifest is malformed")
	}
	if !versionRE.MatchString(m.Version) || !hexRE.MatchString(m.SHA256) {
		return nil, errors.New("update manifest is malformed")
	}
	if m.OS != goos || m.Arch != goarch {
		return nil, errors.New("update manifest is for another platform")
	}
	sig, err := base64.StdEncoding.DecodeString(m.Signature)
	if err != nil || !ed25519.Verify(key, m.SignedMessage(), sig) {
		return nil, errors.New("update manifest signature is invalid")
	}
	return &m, nil
}

// Install verifies the artifact digest and atomically replaces exePath.
func Install(m *Manifest, artifact []byte, exePath string) error {
	sum := sha256.Sum256(artifact)
	if hex.EncodeToString(sum[:]) != m.SHA256 {
		return errors.New("update artifact digest does not match the signed manifest")
	}
	dir := filepath.Dir(exePath)
	tmp, err := os.CreateTemp(dir, ".sep-connector-update-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(artifact); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Chmod(0o755); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp.Name(), exePath); err != nil {
		return err
	}
	return ErrRestartRequired
}
