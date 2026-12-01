# ADR-0012: Git hosting integration — gateway, service-owned Forgejo, RBAC synchronisation

- Status: Accepted
- Date: 2026-11-21
- Refines: ADR-0008

## Context

Forgejo provides Git storage, pull requests, reviews, issues and branch
protection. The platform must stay the authority for identity, tenancy and
authorization, Git permissions must also hold inside Forgejo (HTTPS and SSH),
Forgejo's admin credentials and UI must never be exposed, and enterprise
tenants may later get dedicated instances.

## Decision

**Ownership and naming**

- Forgejo runs on the internal network only (HTTP never published; SSH
  published for Git). A platform service account (`sep-platform`, Forgejo
  admin) owns every Forgejo organization and repository. Users are **never**
  organization owners.
- Platform organization slug = Forgejo organization name; repository name =
  Forgejo repository name. Clone paths are therefore identical over HTTPS and
  SSH. Organization slugs are immutable; reserved names include Forgejo's.
- Each platform user gets a Forgejo account named `u-<uuid hex>` (derived from
  the immutable user id; cannot collide with slugs), created on first use with
  a random password that is discarded after minting a scoped token
  (`write:repository`, `write:issue`). The token is stored AES-256-GCM
  encrypted (`@sep/crypto`, AAD = instance + user, key id prefix for rotation)
  and never shown to anyone. Nobody can log into Forgejo's UI as a user.

**Authorization (two independent layers)**

- Platform RBAC is the source of truth. The worker reconciles each repository's
  Forgejo collaborators (`read`/`write`/`admin`) from platform permissions
  (`repository.read/write/admin`, same evaluator as the API) on every
  membership, role or team change (`git.sync-access` jobs; inline for newly
  created repositories). Deactivated users and non-members are removed.
- The git gateway and the API check platform permissions first; the request is
  then executed **as the user's Forgejo account**, so Forgejo enforces
  collaborator permissions, branch protection, required approvals and
  "no self-approval" again.

**Git routing layer**

- HTTPS: raw Fastify route `/git/{owner}/{repo}.git/{info/refs|git-upload-pack|git-receive-pack}`
  in the Core API. Only smart-HTTP endpoints are allowed (everything else
  404). Authentication: HTTP Basic with a platform git token
  (`sep_git_…`, 256-bit, SHA-256 hashed at rest, scopes `git:read`/`git:write`,
  expiry, revocation). Anonymous access only for reads of PUBLIC repositories;
  unknown and private repositories both answer 401 to anonymous callers.
  Pack data is streamed, never buffered. Client headers are allow-listed (no
  auth/identity headers reach Forgejo).
- SSH: Forgejo's built-in SSH server; public keys are registered through the
  platform API (fingerprint unique platform-wide) and installed on the user's
  Forgejo account by the service account.
- Tenant-to-instance mapping: `tenants.git_instance_id` (null = shared
  instance), `git_instances` holds URLs only. Dedicated instances require a
  per-instance credential provider (Phase 6); requests for an unconfigured
  instance fail closed (503).

**Consistency**

- Repository create/fork: DB row and Forgejo repository are created in one
  database transaction; if the database step fails the Forgejo repository is
  deleted (compensation). Delete/rename/visibility: DB change first, Forgejo
  call last inside the transaction (Forgejo failure rolls back the DB).

**Events**

- Each Forgejo organization gets a webhook to
  `/api/v1/internal/git/webhooks/forgejo/{tenantId}` signed with a per-tenant
  secret derived from a master secret (HMAC). Deliveries are verified over the
  raw body, de-duplicated by delivery id in Redis (replay protection), audited
  (`git.push`) and queued for indexing (Phase 3).

## Consequences

- Users can only interact with Git through platform-controlled paths; a
  compromised user token cannot reach Forgejo's API or UI.
- Collaborator sync is eventually consistent (seconds). The gateway's platform
  check is immediate, so revocation is effective at once for HTTPS; SSH relies
  on the sync job.
- The database transaction is held open during Forgejo calls (≈100 ms). An
  orphaned Forgejo repository can remain if the commit itself fails after the
  Forgejo call; a reconciliation job is future work.
- Forgejo is GPLv3+ and runs unmodified as a separate service (ADR-0008).

## Addendum (Phase 2b, 2026-11-21)

- **Labels, milestones, tags, releases, wiki, stars, watching, notifications**
  are Forgejo features exposed through the API, executed as the acting user.
  Notifications are filtered to repositories the user can still see and never
  contain Forgejo URLs. Release assets and wiki Git transport are not exposed.
- **Token scope rotation**: `git_user_accounts.token_scopes_version`; outdated
  Forgejo tokens are rotated on next use and every superseded platform token of
  the account is deleted.
- **Repository transfer** (same or another workspace): one database
  transaction that switches the RLS context, removes source-workspace
  repository grants and moves the row through the `repositories_transfer`
  UPDATE policy plus `repositories_transfer_read` SELECT policy — both active
  only when the transfer target is declared transaction-locally
  (`allowRepositoryTransferTo`). Ids, forks and rule history stay linked;
  Forgejo transfer is the last step.
- **Organization rename**: the platform slug changes immediately
  (`ON UPDATE CASCADE` to repository owner slugs; the gateway routes by the
  platform slug); a `git.rename-organization` job renames the Forgejo
  organization so SSH paths follow. Old URLs are not redirected.
