// Package gateway is the agent's client for the platform's connector gateway.
// All traffic is outbound HTTPS; after enrollment every request carries the
// agent's client certificate (mTLS) and only the pinned connector CA is trusted.
package gateway

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const maxResponseBytes = 1 << 20

// Client talks to one gateway.
type Client struct {
	base *url.URL
	http *http.Client
}

// StatusError is a non-2xx gateway answer.
type StatusError struct{ Status int }

func (e *StatusError) Error() string { return fmt.Sprintf("gateway answered %d", e.Status) }

// New builds a client. cert may be nil (enrollment only).
func New(baseURL string, roots *x509.CertPool, cert *tls.Certificate) (*Client, error) {
	base, err := url.Parse(strings.TrimRight(baseURL, "/"))
	if err != nil || base.Scheme != "https" {
		return nil, errors.New("gateway URL must be https")
	}
	if roots == nil {
		return nil, errors.New("a pinned gateway CA is required")
	}
	tlsConfig := &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: roots}
	if cert != nil {
		c := *cert
		tlsConfig.Certificates = []tls.Certificate{c}
	}
	transport := &http.Transport{
		TLSClientConfig:       tlsConfig,
		Proxy:                 http.ProxyFromEnvironment,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 30 * time.Second,
		IdleConnTimeout:       90 * time.Second,
		MaxIdleConns:          4,
	}
	return &Client{
		base: base,
		http: &http.Client{
			Transport: transport,
			Timeout:   60 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return errors.New("redirects are not followed")
			},
		},
	}, nil
}

func (c *Client) do(ctx context.Context, method, path string, body, out any) error {
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base.String()+path, reader)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, maxResponseBytes+1))
	if err != nil {
		return err
	}
	if len(data) > maxResponseBytes {
		return errors.New("gateway response too large")
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return &StatusError{Status: res.StatusCode}
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(data, out)
}

// EnrollRequest / EnrollResponse mirror the gateway schema.
type EnrollRequest struct {
	Token        string `json:"token"`
	CSR          string `json:"csr"`
	Hostname     string `json:"hostname"`
	AgentVersion string `json:"agentVersion"`
	OS           string `json:"os"`
	Arch         string `json:"arch"`
}

type EnrollResponse struct {
	InstanceID               string    `json:"instanceId"`
	Certificate              string    `json:"certificate"`
	CACertificate            string    `json:"caCertificate"`
	NotAfter                 time.Time `json:"notAfter"`
	RenewAfter               time.Time `json:"renewAfter"`
	HeartbeatIntervalSeconds int       `json:"heartbeatIntervalSeconds"`
}

func (c *Client) Enroll(ctx context.Context, req EnrollRequest) (*EnrollResponse, error) {
	var out EnrollResponse
	if err := c.do(ctx, http.MethodPost, "/connector/v1/enroll", req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

type RenewResponse struct {
	Certificate   string    `json:"certificate"`
	CACertificate string    `json:"caCertificate"`
	NotAfter      time.Time `json:"notAfter"`
	RenewAfter    time.Time `json:"renewAfter"`
}

func (c *Client) Renew(ctx context.Context, csr string) (*RenewResponse, error) {
	var out RenewResponse
	if err := c.do(ctx, http.MethodPost, "/connector/v1/renew", map[string]string{"csr": csr}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

type IntegrationHealth struct {
	IntegrationID string  `json:"integrationId"`
	Healthy       bool    `json:"healthy"`
	ErrorCode     *string `json:"errorCode"`
}

type HeartbeatRequest struct {
	AgentVersion string              `json:"agentVersion"`
	OS           string              `json:"os"`
	Arch         string              `json:"arch"`
	Integrations []IntegrationHealth `json:"integrations"`
}

type HeartbeatResponse struct {
	RenewRequired            bool `json:"renewRequired"`
	HeartbeatIntervalSeconds int  `json:"heartbeatIntervalSeconds"`
	UpdateAvailable          bool `json:"updateAvailable"`
}

func (c *Client) Heartbeat(ctx context.Context, req HeartbeatRequest) (*HeartbeatResponse, error) {
	var out HeartbeatResponse
	if err := c.do(ctx, http.MethodPost, "/connector/v1/heartbeat", req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// BoundIntegration is a platform integration executed by this connector.
type BoundIntegration struct {
	ID       string          `json:"id"`
	Provider string          `json:"provider"`
	Config   json.RawMessage `json:"config"`
}

func (c *Client) Integrations(ctx context.Context) ([]BoundIntegration, error) {
	var out struct {
		Integrations []BoundIntegration `json:"integrations"`
	}
	if err := c.do(ctx, http.MethodGet, "/connector/v1/integrations", nil, &out); err != nil {
		return nil, err
	}
	return out.Integrations, nil
}

// Job is one leased work item.
type Job struct {
	ID            string          `json:"id"`
	Type          string          `json:"type"`
	IntegrationID string          `json:"integrationId"`
	Attempt       int             `json:"attempt"`
	Payload       json.RawMessage `json:"payload"`
}

func (c *Client) Lease(ctx context.Context, max int) ([]Job, error) {
	var out struct {
		Jobs []Job `json:"jobs"`
	}
	if err := c.do(ctx, http.MethodPost, "/connector/v1/jobs/lease", map[string]int{"max": max}, &out); err != nil {
		return nil, err
	}
	return out.Jobs, nil
}

func (c *Client) Result(ctx context.Context, jobID string, result any) error {
	return c.do(ctx, http.MethodPost, "/connector/v1/jobs/"+url.PathEscape(jobID)+"/result", result, nil)
}

// UpdateInfo is the gateway's answer to an update check.
type UpdateInfo struct {
	Available bool            `json:"available"`
	Manifest  json.RawMessage `json:"manifest"`
}

func (c *Client) UpdateInfo(ctx context.Context) (*UpdateInfo, error) {
	var out UpdateInfo
	if err := c.do(ctx, http.MethodGet, "/connector/v1/update", nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// DownloadArtifact streams the update artifact (size-limited) into w.
func (c *Client) DownloadArtifact(ctx context.Context, w io.Writer, maxBytes int64) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base.String()+"/connector/v1/update/artifact", nil)
	if err != nil {
		return err
	}
	res, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return &StatusError{Status: res.StatusCode}
	}
	n, err := io.Copy(w, io.LimitReader(res.Body, maxBytes+1))
	if err != nil {
		return err
	}
	if n > maxBytes {
		return errors.New("update artifact too large")
	}
	return nil
}
