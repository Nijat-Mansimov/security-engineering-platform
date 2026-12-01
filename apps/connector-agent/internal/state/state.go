// Package state persists the agent identity (private key, certificate, CA)
// in the state directory with owner-only permissions.
package state

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"errors"
	"os"
	"path/filepath"
	"time"
)

// Identity is what enrollment produced.
type Identity struct {
	InstanceID string    `json:"instanceId"`
	NotAfter   time.Time `json:"notAfter"`
	RenewAfter time.Time `json:"renewAfter"`
}

// Store reads and writes files under Dir.
type Store struct{ Dir string }

const (
	keyFile      = "agent.key"
	certFile     = "agent.crt"
	caFile       = "ca.crt"
	identityFile = "identity.json"
)

// Ensure creates the state directory (0700).
func (s Store) Ensure() error {
	if err := os.MkdirAll(s.Dir, 0o700); err != nil {
		return err
	}
	return os.Chmod(s.Dir, 0o700)
}

func (s Store) path(name string) string { return filepath.Join(s.Dir, name) }

// writeAtomic writes data to name with mode 0600 via rename.
func (s Store) writeAtomic(name string, data []byte) error {
	tmp, err := os.CreateTemp(s.Dir, "."+name+".*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), s.path(name))
}

// Enrolled reports whether an identity exists.
func (s Store) Enrolled() bool {
	_, err := os.Stat(s.path(identityFile))
	return err == nil
}

// NewKeyAndCSR generates a P-256 key (kept locally) and a CSR for it.
func NewKeyAndCSR(commonName string) (*ecdsa.PrivateKey, string, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, "", err
	}
	der, err := x509.CreateCertificateRequest(rand.Reader, &x509.CertificateRequest{
		Subject: pkix.Name{CommonName: commonName},
	}, key)
	if err != nil {
		return nil, "", err
	}
	return key, string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE REQUEST", Bytes: der})), nil
}

// Save stores key, certificate, CA and identity.
func (s Store) Save(key *ecdsa.PrivateKey, certPEM, caPEM string, id Identity) error {
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return err
	}
	if err := s.writeAtomic(keyFile, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})); err != nil {
		return err
	}
	if err := s.writeAtomic(certFile, []byte(certPEM)); err != nil {
		return err
	}
	if caPEM != "" {
		if err := s.writeAtomic(caFile, []byte(caPEM)); err != nil {
			return err
		}
	}
	data, _ := json.Marshal(id)
	return s.writeAtomic(identityFile, data)
}

// Load returns the client certificate, the pinned CA pool and the identity.
func (s Store) Load() (tls.Certificate, *x509.CertPool, Identity, error) {
	var id Identity
	cert, err := tls.LoadX509KeyPair(s.path(certFile), s.path(keyFile))
	if err != nil {
		return cert, nil, id, err
	}
	caPEM, err := os.ReadFile(s.path(caFile))
	if err != nil {
		return cert, nil, id, err
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(caPEM) {
		return cert, nil, id, errors.New("stored CA certificate is invalid")
	}
	raw, err := os.ReadFile(s.path(identityFile))
	if err != nil {
		return cert, nil, id, err
	}
	if err := json.Unmarshal(raw, &id); err != nil {
		return cert, nil, id, err
	}
	return cert, pool, id, nil
}
