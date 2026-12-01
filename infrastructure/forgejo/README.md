# Forgejo deployment

Local development runs `codeberg.org/forgejo/forgejo:14.0.5-rootless` from
`docker-compose.yml`:

- database `forgejo` (own role, created by `infrastructure/docker/postgres/init/02-create-forgejo-db.sh`)
- configuration through `FORGEJO__section__KEY` environment variables
  (registration disabled, users cannot create organizations, push-to-create
  disabled, webhooks only to host `api`, swagger off, mail off)
- `forgejo-init` creates the `sep-platform` service account (idempotent)
- HTTP (3000) is internal only; SSH (2222) is published on `127.0.0.1:12222`

Production (Phase 7): dedicated database, persistent volumes with backups,
TLS termination for SSH/HTTPS routing, admin token from the secret manager,
and automated provisioning for dedicated enterprise instances.
