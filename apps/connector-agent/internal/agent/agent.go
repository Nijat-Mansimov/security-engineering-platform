// Package agent runs the connector lifecycle: enroll, heartbeat, lease and
// execute jobs, renew the certificate, apply verified updates.
package agent

import (
	"bytes"
	"context"
	"crypto/x509"
	"errors"
	"log/slog"
	"os"
	"runtime"
	"sync"
	"time"

	"github.com/sep/connector-agent/internal/adapters/common"
	"github.com/sep/connector-agent/internal/config"
	"github.com/sep/connector-agent/internal/gateway"
	"github.com/sep/connector-agent/internal/jobs"
	"github.com/sep/connector-agent/internal/state"
	"github.com/sep/connector-agent/internal/update"
)

// Version is set at build time (-ldflags "-X …agent.Version=…").
var Version = "0.1.0"

const healthCheckInterval = 60 * time.Second

// Agent holds the runtime state.
type Agent struct {
	cfg        *config.Config
	store      state.Store
	log        *slog.Logger
	dispatcher *jobs.Dispatcher

	mu       sync.Mutex
	health   []gateway.IntegrationHealth
	healthAt time.Time
	client   *gateway.Client
	identity state.Identity
}

// New builds an agent.
func New(cfg *config.Config, log *slog.Logger) *Agent {
	return &Agent{
		cfg:        cfg,
		store:      state.Store{Dir: cfg.StateDir},
		log:        log,
		dispatcher: jobs.NewDispatcher(cfg.Integrations),
	}
}

func (a *Agent) bootstrapRoots() (*x509.CertPool, error) {
	pem := a.cfg.GatewayCAPEM
	if len(pem) == 0 {
		if a.cfg.GatewayCAFile == "" {
			return nil, errors.New("SEP_GATEWAY_CA_FILE (or SEP_GATEWAY_CA_PEM_B64) is required for enrollment")
		}
		var err error
		if pem, err = os.ReadFile(a.cfg.GatewayCAFile); err != nil {
			return nil, err
		}
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(pem) {
		return nil, errors.New("gateway CA file is invalid")
	}
	return pool, nil
}

// EnsureEnrolled enrolls once with the single-use token.
func (a *Agent) EnsureEnrolled(ctx context.Context) error {
	if err := a.store.Ensure(); err != nil {
		return err
	}
	if a.store.Enrolled() {
		return nil
	}
	if a.cfg.EnrollmentToken == "" {
		return errors.New("not enrolled and SEP_ENROLLMENT_TOKEN is not set")
	}
	roots, err := a.bootstrapRoots()
	if err != nil {
		return err
	}
	client, err := gateway.New(a.cfg.GatewayURL, roots, nil)
	if err != nil {
		return err
	}
	key, csr, err := state.NewKeyAndCSR(a.cfg.Hostname)
	if err != nil {
		return err
	}
	res, err := client.Enroll(ctx, gateway.EnrollRequest{
		Token: a.cfg.EnrollmentToken, CSR: csr, Hostname: a.cfg.Hostname,
		AgentVersion: Version, OS: runtime.GOOS, Arch: runtime.GOARCH,
	})
	if err != nil {
		return err
	}
	if err := a.store.Save(key, res.Certificate, res.CACertificate, state.Identity{
		InstanceID: res.InstanceID, NotAfter: res.NotAfter, RenewAfter: res.RenewAfter,
	}); err != nil {
		return err
	}
	a.log.Info("enrolled", "instanceId", res.InstanceID, "notAfter", res.NotAfter)
	return nil
}

func (a *Agent) connect() error {
	cert, roots, id, err := a.store.Load()
	if err != nil {
		return err
	}
	client, err := gateway.New(a.cfg.GatewayURL, roots, &cert)
	if err != nil {
		return err
	}
	a.mu.Lock()
	a.client, a.identity = client, id
	a.mu.Unlock()
	return nil
}

func (a *Agent) renew(ctx context.Context) error {
	key, csr, err := state.NewKeyAndCSR(a.cfg.Hostname)
	if err != nil {
		return err
	}
	res, err := a.client.Renew(ctx, csr)
	if err != nil {
		return err
	}
	a.identity.NotAfter, a.identity.RenewAfter = res.NotAfter, res.RenewAfter
	if err := a.store.Save(key, res.Certificate, res.CACertificate, a.identity); err != nil {
		return err
	}
	a.log.Info("certificate renewed", "notAfter", res.NotAfter)
	return a.connect()
}

func (a *Agent) integrationHealth(ctx context.Context) []gateway.IntegrationHealth {
	a.mu.Lock()
	defer a.mu.Unlock()
	if time.Since(a.healthAt) < healthCheckInterval && a.health != nil {
		return a.health
	}
	bound, err := a.client.Integrations(ctx)
	if err != nil {
		a.log.Warn("integration list unavailable", "error", err.Error())
		return a.health
	}
	out := []gateway.IntegrationHealth{}
	for _, b := range bound {
		item := gateway.IntegrationHealth{IntegrationID: b.ID, Healthy: true}
		local, ok := a.cfg.Integrations[b.ID]
		var checkErr error
		if !ok || local.Provider != b.Provider {
			checkErr = &common.Error{Code: "connector.integration_not_configured"}
		} else if target, err := a.dispatcher.NewTarget(local, b.Config); err != nil {
			checkErr = err
		} else {
			cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
			checkErr = target.Health(cctx)
			cancel()
		}
		if checkErr != nil {
			code, _ := common.Classify(checkErr)
			item.Healthy, item.ErrorCode = false, &code
		}
		out = append(out, item)
	}
	a.health, a.healthAt = out, time.Now()
	return out
}

// Cycle runs one heartbeat + lease + execute round.
func (a *Agent) Cycle(ctx context.Context) error {
	hb, err := a.client.Heartbeat(ctx, gateway.HeartbeatRequest{
		AgentVersion: Version, OS: runtime.GOOS, Arch: runtime.GOARCH, Integrations: a.integrationHealth(ctx),
	})
	if err != nil {
		return err
	}
	if hb.RenewRequired || time.Now().After(a.identity.RenewAfter) {
		if err := a.renew(ctx); err != nil {
			a.log.Warn("certificate renewal failed", "error", err.Error())
		}
	}
	leased, err := a.client.Lease(ctx, a.cfg.MaxConcurrentJobs)
	if err != nil {
		return err
	}
	for _, job := range leased {
		jctx, cancel := context.WithTimeout(ctx, 4*time.Minute)
		result := a.dispatcher.Run(jctx, job)
		cancel()
		// Only ids, types and codes are logged; never payloads or credentials.
		a.log.Info("job finished", "jobId", job.ID, "type", job.Type, "status", result.Status, "errorCode", deref(result.ErrorCode))
		if err := a.client.Result(ctx, job.ID, result); err != nil {
			a.log.Warn("result report failed", "jobId", job.ID, "error", err.Error())
		}
	}
	if a.cfg.UpdatesEnabled && hb.UpdateAvailable {
		if err := a.applyUpdate(ctx); err != nil {
			return err
		}
	}
	return nil
}

func (a *Agent) applyUpdate(ctx context.Context) error {
	key, err := update.ParsePublicKey(a.cfg.UpdatePublicKey)
	if err != nil {
		return err
	}
	info, err := a.client.UpdateInfo(ctx)
	if err != nil || !info.Available {
		return err
	}
	manifest, err := update.Verify(info.Manifest, key, runtime.GOOS, runtime.GOARCH)
	if err != nil {
		a.log.Warn("update rejected", "reason", err.Error())
		return nil
	}
	if manifest.Version == Version {
		return nil
	}
	var buf bytes.Buffer
	if err := a.client.DownloadArtifact(ctx, &buf, 256<<20); err != nil {
		return err
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	a.log.Info("installing update", "version", manifest.Version)
	return update.Install(manifest, buf.Bytes(), exe)
}

// Run executes until the context ends (once=true: one cycle).
func (a *Agent) Run(ctx context.Context, once bool) error {
	if err := a.EnsureEnrolled(ctx); err != nil {
		return err
	}
	if err := a.connect(); err != nil {
		return err
	}
	if once {
		return a.Cycle(ctx)
	}
	backoff := a.cfg.PollInterval
	for {
		err := a.Cycle(ctx)
		if errors.Is(err, update.ErrRestartRequired) {
			return err
		}
		wait := a.cfg.PollInterval
		if err != nil {
			a.log.Warn("cycle failed", "error", err.Error())
			backoff = min(backoff*2, 5*time.Minute)
			wait = backoff
		} else {
			backoff = a.cfg.PollInterval
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(wait):
		}
	}
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
