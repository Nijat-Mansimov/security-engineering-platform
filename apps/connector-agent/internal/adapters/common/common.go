// Package common holds what vendor adapters share: the rule snapshot, results,
// error codes and a bounded HTTP client for local vendor APIs.
package common

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"
)

// Rule is the immutable snapshot sent by the platform.
type Rule struct {
	UID         string  `json:"uid"`
	Name        string  `json:"name"`
	Description *string `json:"description"`
	Severity    *string `json:"severity"`
	Dialect     string  `json:"dialect"`
	Query       string  `json:"query"`
	CommitSha   string  `json:"commitSha"`
}

// RuleStatus is the observed target state.
type RuleStatus struct {
	Exists         bool  `json:"exists"`
	Enabled        *bool `json:"enabled"`
	ContentMatches *bool `json:"contentMatches"`
}

// Error carries a stable code; messages never include credentials or bodies.
type Error struct {
	Code      string
	Retryable bool
}

func (e *Error) Error() string { return e.Code }

// ForStatus maps a vendor HTTP status to an Error.
func ForStatus(status int) *Error {
	switch {
	case status == 401 || status == 403:
		return &Error{Code: "integration.auth_failed"}
	case status == 404:
		return &Error{Code: "integration.not_found"}
	case status == 429:
		return &Error{Code: "integration.rate_limited", Retryable: true}
	case status >= 500:
		return &Error{Code: "integration.unavailable", Retryable: true}
	default:
		return &Error{Code: "integration.request_rejected"}
	}
}

// Classify converts any error into a code and retry flag.
func Classify(err error) (string, bool) {
	var e *Error
	if errors.As(err, &e) {
		return e.Code, e.Retryable
	}
	return "integration.unavailable", true
}

var uidRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$`)

// ValidUID checks the rule id format before it is used in names and URLs.
func ValidUID(uid string) bool { return uidRE.MatchString(uid) }

// NormalizeQuery collapses whitespace for content comparison.
func NormalizeQuery(q string) string { return strings.Join(strings.Fields(q), " ") }

// HTTPClient builds a client for a local vendor endpoint: https unless
// explicitly allowed, optional private CA, no redirects, bounded time.
func HTTPClient(baseURL, caFile string, allowHTTP bool) (*http.Client, *url.URL, error) {
	u, err := url.Parse(strings.TrimRight(baseURL, "/"))
	if err != nil || u.Host == "" {
		return nil, nil, &Error{Code: "integration.config_invalid"}
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && allowHTTP) {
		return nil, nil, &Error{Code: "integration.config_invalid"}
	}
	if u.User != nil {
		return nil, nil, &Error{Code: "integration.config_invalid"}
	}
	tlsConfig := &tls.Config{MinVersion: tls.VersionTLS12}
	if caFile != "" {
		pem, err := os.ReadFile(caFile)
		if err != nil {
			return nil, nil, &Error{Code: "integration.config_invalid"}
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(pem) {
			return nil, nil, &Error{Code: "integration.config_invalid"}
		}
		tlsConfig.RootCAs = pool
	}
	client := &http.Client{
		Timeout:   30 * time.Second,
		Transport: &http.Transport{TLSClientConfig: tlsConfig, Proxy: http.ProxyFromEnvironment, ResponseHeaderTimeout: 20 * time.Second},
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return errors.New("redirects are not followed")
		},
	}
	return client, u, nil
}

// ReadBody reads at most 2 MiB.
func ReadBody(res *http.Response) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(res.Body, 2<<20+1))
	if err != nil {
		return nil, &Error{Code: "integration.unavailable", Retryable: true}
	}
	if len(data) > 2<<20 {
		return nil, &Error{Code: "integration.invalid_response"}
	}
	return data, nil
}

// Transport wraps network errors as retryable integration errors.
func Transport(err error) error {
	if err == nil {
		return nil
	}
	return &Error{Code: "integration.unavailable", Retryable: true}
}

// Describe builds the managed-rule description.
func Describe(r Rule) string {
	sha := r.CommitSha
	if len(sha) > 12 {
		sha = sha[:12]
	}
	return fmt.Sprintf("%s — managed by Security Engineering Platform (rule %s, commit %s)", r.Name, r.UID, sha)
}
