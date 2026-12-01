# @sep/forgejo

Forgejo adapter shared by the Core API and the worker (ADR-0012):

- `client.ts` — typed client for the Forgejo v1 API subset the platform uses;
  admin vs. acting-user authentication; sanitised errors.
- `accounts.ts` — just-in-time Forgejo account + encrypted token per platform user.
- `access-sync.ts` — reconciles repository collaborators with platform RBAC.
- `instances.ts` — shared-instance registration and tenant-to-instance mapping.

Contract tests run against a real Forgejo in `tests/integration/git.test.mjs`.
Forgejo version is pinned in `docker-compose.yml` (`14.0.5-rootless`); upgrade by
bumping the tag and running the integration suite.
