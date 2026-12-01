# Connector agent (`sep-connector`)

Go agent that runs inside a customer network and executes allow-listed
detection-rule jobs against local SIEM/XDR APIs for the Security Engineering
Platform ([ADR-0016](../../docs/adr/0016-connector-agent-and-gateway.md),
[integration guide](../../docs/integrations/README.md)).

- Outbound HTTPS only, to the connector gateway; mutual TLS after enrollment;
  the connector CA is pinned.
- Fixed job types: `RULE_VALIDATE`, `RULE_DEPLOY`, `RULE_DELETE`,
  `RULE_STATUS`, `INTEGRATION_HEALTH`. Unknown types are refused. There is no
  command execution: `internal/agent/security_test.go` fails the build if any
  file imports `os/exec`, `plugin`, `unsafe`, `net/rpc` or calls
  `syscall.Exec`/`ForkExec`/`os.StartProcess`.
- Vendor credentials are read locally and never sent to the platform; job
  results contain ids, outcomes and error codes only; logs contain no payloads
  or credentials.
- Standard library only (no third-party Go modules).

## Build and test

```bash
make test-go                                   # gofmt, vet, tests (Docker, no local Go)
docker compose --profile connector build connector-agent
```

The image is distroless (`static-debian12:nonroot`): no shell, runs as uid
65532, state in `/var/lib/sep-connector` (mode 0700, files 0600).

## Configuration

| Variable                                         | Required     | Meaning                                                          |
| ------------------------------------------------ | ------------ | ---------------------------------------------------------------- |
| `SEP_GATEWAY_URL`                                | yes          | `https://…` URL of the connector gateway                         |
| `SEP_GATEWAY_CA_FILE` / `SEP_GATEWAY_CA_PEM_B64` | first run    | Connector CA certificate (trust anchor for enrollment)           |
| `SEP_ENROLLMENT_TOKEN`                           | first run    | Single-use token from `POST …/connectors/{id}/enrollment-tokens` |
| `SEP_CREDENTIALS_FILE`                           | yes¹         | JSON file (mode 0600) with local integration credentials         |
| `SEP_CREDENTIALS_JSON`                           | yes¹         | Same content as an environment variable (container secrets)      |
| `SEP_STATE_DIR`                                  | no           | Identity storage, default `/var/lib/sep-connector`               |
| `SEP_HOSTNAME`                                   | no           | Reported host name (default: OS host name)                       |
| `SEP_POLL_INTERVAL_SECONDS`                      | no           | Job polling interval, default 5                                  |
| `SEP_UPDATES_ENABLED`                            | no           | `true` to install verified updates                               |
| `SEP_UPDATE_PUBLIC_KEY`                          | with updates | Base64 Ed25519 release public key                                |

¹ one of the two.

Credentials file:

```json
{
  "integrations": [
    {
      "id": "<platform integration id>",
      "provider": "splunk",
      "secret": "<Splunk authentication token>",
      "baseUrl": "https://splunk.internal:8089",
      "caCertFile": "/etc/sep-connector/splunk-ca.pem"
    },
    {
      "id": "<platform integration id>",
      "provider": "cortex-xsiam",
      "secret": "<XSIAM API key>",
      "apiKeyId": "42"
    }
  ]
}
```

`baseUrl`/`apiKeyId` override the non-secret configuration stored on the
platform. `allowInsecureHttp: true` permits `http://` vendor URLs (test
environments only).

## Run

```bash
sep-connector run          # enroll on first start, then heartbeat + jobs
sep-connector run --once   # one cycle (used by the end-to-end tests)
sep-connector version
```

Exit code 3 means a verified update was installed: let the supervisor
(systemd `Restart=always`, Kubernetes, Docker `restart: unless-stopped`)
restart the process.

## Not implemented yet

Windows service packaging, a signed release pipeline producing update
manifests (G-CON-3), proxy authentication, concurrent job execution (one job
at a time), and adapters for Microsoft Sentinel and Elastic (G-INT-2).
