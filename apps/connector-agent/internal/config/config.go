// Package config loads the agent configuration from the environment and an
// optional credentials file. Credentials never leave the customer host: they
// are used only for calls to local SIEM/XDR APIs.
package config

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Integration is the local view of one platform integration: where its API
// lives and the credential to use. Both are keyed by the platform integration id.
type Integration struct {
	ID       string `json:"id"`
	Provider string `json:"provider"`
	// BaseURL overrides the base URL sent by the platform (optional).
	BaseURL string `json:"baseUrl,omitempty"`
	// Secret is the vendor credential (Splunk token or XSIAM API key).
	Secret string `json:"secret"`
	// APIKeyID is required for Cortex XSIAM.
	APIKeyID string `json:"apiKeyId,omitempty"`
	// CACertFile trusts a private CA for this vendor endpoint (optional).
	CACertFile string `json:"caCertFile,omitempty"`
	// AllowInsecureHTTP permits http:// vendor URLs (test environments only).
	AllowInsecureHTTP bool `json:"allowInsecureHttp,omitempty"`
}

// Config is the complete agent configuration.
type Config struct {
	GatewayURL        string
	GatewayCAFile     string
	GatewayCAPEM      []byte
	StateDir          string
	EnrollmentToken   string
	Hostname          string
	PollInterval      time.Duration
	UpdatePublicKey   string
	UpdatesEnabled    bool
	Integrations      map[string]Integration
	MaxConcurrentJobs int
}

var uuidRE = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// Load reads SEP_* environment variables and the credentials file.
func Load(getenv func(string) string) (*Config, error) {
	cfg := &Config{
		GatewayURL:        getenv("SEP_GATEWAY_URL"),
		GatewayCAFile:     getenv("SEP_GATEWAY_CA_FILE"),
		StateDir:          getenv("SEP_STATE_DIR"),
		EnrollmentToken:   getenv("SEP_ENROLLMENT_TOKEN"),
		Hostname:          getenv("SEP_HOSTNAME"),
		UpdatePublicKey:   getenv("SEP_UPDATE_PUBLIC_KEY"),
		UpdatesEnabled:    getenv("SEP_UPDATES_ENABLED") == "true",
		PollInterval:      5 * time.Second,
		MaxConcurrentJobs: 1,
		Integrations:      map[string]Integration{},
	}
	if cfg.StateDir == "" {
		cfg.StateDir = "/var/lib/sep-connector"
	}
	if cfg.Hostname == "" {
		if h, err := os.Hostname(); err == nil {
			cfg.Hostname = h
		}
	}
	if v := getenv("SEP_POLL_INTERVAL_SECONDS"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 300 {
			return nil, errors.New("SEP_POLL_INTERVAL_SECONDS must be 1-300")
		}
		cfg.PollInterval = time.Duration(n) * time.Second
	}
	u, err := url.Parse(cfg.GatewayURL)
	if err != nil || u.Scheme != "https" || u.Host == "" {
		return nil, errors.New("SEP_GATEWAY_URL must be an https URL")
	}
	if cfg.UpdatesEnabled && cfg.UpdatePublicKey == "" {
		return nil, errors.New("SEP_UPDATE_PUBLIC_KEY is required when updates are enabled")
	}
	if b64 := getenv("SEP_GATEWAY_CA_PEM_B64"); b64 != "" {
		pem, err := base64.StdEncoding.DecodeString(b64)
		if err != nil {
			return nil, errors.New("SEP_GATEWAY_CA_PEM_B64 is not valid base64")
		}
		cfg.GatewayCAPEM = pem
	}
	if path := getenv("SEP_CREDENTIALS_FILE"); path != "" {
		if err := loadCredentialsFile(path, cfg); err != nil {
			return nil, err
		}
	} else if inline := getenv("SEP_CREDENTIALS_JSON"); inline != "" {
		// Container secret injected as an environment variable (file preferred).
		if err := parseCredentials([]byte(inline), cfg); err != nil {
			return nil, err
		}
	}
	return cfg, nil
}

func loadCredentialsFile(path string, cfg *Config) error {
	info, err := os.Stat(path)
	if err != nil {
		return fmt.Errorf("credentials file: %w", err)
	}
	if info.Mode().Perm()&0o077 != 0 {
		return errors.New("credentials file must not be readable by group or others (chmod 600)")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("credentials file: %w", err)
	}
	return parseCredentials(data, cfg)
}

func parseCredentials(data []byte, cfg *Config) error {
	var file struct {
		Integrations []Integration `json:"integrations"`
	}
	dec := json.NewDecoder(strings.NewReader(string(data)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&file); err != nil {
		return errors.New("credentials file is not valid JSON")
	}
	for _, in := range file.Integrations {
		if !uuidRE.MatchString(in.ID) {
			return errors.New("credentials file: integration id must be a UUID")
		}
		if in.Secret == "" {
			return fmt.Errorf("credentials file: integration %s has no secret", in.ID)
		}
		if in.Provider != "splunk" && in.Provider != "cortex-xsiam" {
			return fmt.Errorf("credentials file: integration %s has unsupported provider", in.ID)
		}
		cfg.Integrations[in.ID] = in
	}
	return nil
}
