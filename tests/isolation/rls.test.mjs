// Tenant isolation at the database layer (ADR-0004). Connects as the runtime
// role `sep_app` (DATABASE_URL) — exactly what the API and worker use — and
// proves that RLS and composite foreign keys hold even when application code
// "forgets" a tenant filter.
import { randomBytes, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import databasePkg from '@sep/database';
import sharedTypes from '@sep/shared-types';

const {
  PrismaClient,
  withDbContext,
  InvalidDbContextError,
  allowRepositoryTransferTo,
  setConnectorLookup,
  setSecretLookup,
} = databasePkg;
const { SYSTEM_ROLES, PERMISSION_DESCRIPTIONS } = sharedTypes;

const DATABASE_URL = process.env.DATABASE_URL;
const TENANT_TABLES = [
  'organizations',
  'tenant_members',
  'teams',
  'team_members',
  'member_roles',
  'audit_logs',
];

describe('PostgreSQL row level security', { skip: !DATABASE_URL && 'DATABASE_URL not set' }, () => {
  const db = new PrismaClient({ datasourceUrl: DATABASE_URL });
  const tag = randomBytes(3).toString('hex');
  const T1 = randomUUID();
  const T2 = randomUUID();
  let u1, u2, org1, org2, team1, team2;

  async function seedTenant(tenantId, user, slug) {
    return withDbContext(db, { tenantId }, async (tx) => {
      await tx.tenant.create({
        data: { id: tenantId, slug, name: slug, kind: 'TEAM', createdByUserId: user.id },
      });
      const org = await tx.organization.create({ data: { tenantId, slug, name: slug } });
      await tx.tenantMember.create({ data: { tenantId, userId: user.id } });
      const team = await tx.team.create({
        data: { tenantId, organizationId: org.id, slug: 'team', name: 'Team' },
      });
      await tx.teamMember.create({ data: { tenantId, teamId: team.id, userId: user.id } });
      await tx.memberRole.create({
        data: {
          tenantId,
          roleKey: 'tenant.owner',
          scope: 'TENANT',
          userId: user.id,
          principalKey: user.id,
          scopeKey: tenantId,
        },
      });
      await tx.auditLog.createMany({ data: { tenantId, action: 'test.seeded' } });
      return { org, team };
    });
  }

  before(async () => {
    u1 = await db.user.create({ data: { username: `rls-a-${tag}` } });
    u2 = await db.user.create({ data: { username: `rls-b-${tag}` } });
    ({ org: org1, team: team1 } = await seedTenant(T1, u1, `rls-t1-${tag}`));
    ({ org: org2, team: team2 } = await seedTenant(T2, u2, `rls-t2-${tag}`));
  });

  after(async () => {
    await db.$disconnect();
  });

  const countBoth = (tx) =>
    Promise.all([
      tx.tenant.count({ where: { id: { in: [T1, T2] } } }),
      tx.organization.count({ where: { tenantId: { in: [T1, T2] } } }),
      tx.tenantMember.count({ where: { tenantId: { in: [T1, T2] } } }),
      tx.team.count({ where: { tenantId: { in: [T1, T2] } } }),
      tx.teamMember.count({ where: { tenantId: { in: [T1, T2] } } }),
      tx.memberRole.count({ where: { tenantId: { in: [T1, T2] } } }),
      tx.auditLog.count({ where: { tenantId: { in: [T1, T2] } } }),
    ]);

  it('without any context no tenant-owned row is visible', async () => {
    assert.deepEqual(await withDbContext(db, {}, countBoth), [0, 0, 0, 0, 0, 0, 0]);
    // and outside any transaction (pooled connection, nothing set)
    assert.deepEqual(await countBoth(db), [0, 0, 0, 0, 0, 0, 0]);
  });

  it('a tenant context sees exactly its own rows', async () => {
    assert.deepEqual(await withDbContext(db, { tenantId: T1 }, countBoth), [1, 1, 1, 1, 1, 1, 1]);
    const ids = await withDbContext(db, { tenantId: T1 }, (tx) =>
      tx.organization.findMany({ where: { tenantId: { in: [T1, T2] } }, select: { id: true } }),
    );
    assert.deepEqual(
      ids.map((r) => r.id),
      [org1.id],
    );
  });

  it('a mismatched user does not widen a tenant context', async () => {
    // u2 is not a member of T1; tenant context still only shows T1, and u2's own T2 rows stay hidden
    assert.deepEqual(
      await withDbContext(db, { tenantId: T1, userId: u2.id }, countBoth),
      [1, 1, 1, 1, 1, 1, 1],
    );
    const visibleT2 = await withDbContext(db, { tenantId: T1, userId: u2.id }, (tx) =>
      tx.tenantMember.count({ where: { tenantId: T2 } }),
    );
    assert.equal(visibleT2, 0);
  });

  it("a user-only context sees only that user's own memberships", async () => {
    const result = await withDbContext(db, { userId: u1.id }, async (tx) => ({
      tenants: (
        await tx.tenant.findMany({ where: { id: { in: [T1, T2] } }, select: { id: true } })
      ).map((t) => t.id),
      members: await tx.tenantMember.count({ where: { tenantId: { in: [T1, T2] } } }),
      teams: await tx.team.count({ where: { tenantId: { in: [T1, T2] } } }),
    }));
    assert.deepEqual(result, { tenants: [T1], members: 1, teams: 0 });
  });

  it('read-only visibility rules never permit UPDATE or DELETE (regression)', async () => {
    const result = await withDbContext(db, { userId: u1.id }, async (tx) => ({
      tenants: await tx.tenant.deleteMany({ where: { id: T1 } }),
      orgs: await tx.organization.deleteMany({ where: { tenantId: T1 } }),
      orgsUpdated: await tx.organization.updateMany({
        where: { tenantId: T1 },
        data: { name: 'x' },
      }),
      members: await tx.tenantMember.deleteMany({ where: { tenantId: T1 } }),
      roles: await tx.memberRole.deleteMany({ where: { tenantId: T1 } }),
    }));
    assert.deepEqual(
      [
        result.tenants.count,
        result.orgs.count,
        result.orgsUpdated.count,
        result.members.count,
        result.roles.count,
      ],
      [0, 0, 0, 0, 0],
    );
    assert.deepEqual(await withDbContext(db, { tenantId: T1 }, countBoth), [1, 1, 1, 1, 1, 1, 1]);
  });

  it('inserts into another tenant are rejected (WITH CHECK)', async () => {
    await assert.rejects(
      withDbContext(db, { tenantId: T1 }, (tx) =>
        tx.organization.create({ data: { tenantId: T2, slug: `evil-${tag}`, name: 'evil' } }),
      ),
      /row-level security/,
    );
    await assert.rejects(
      withDbContext(db, { tenantId: T1 }, (tx) =>
        tx.auditLog.createMany({ data: { tenantId: T2, action: 'forged' } }),
      ),
      /row-level security/,
    );
  });

  it('updates and deletes cannot touch another tenant', async () => {
    const result = await withDbContext(db, { tenantId: T1 }, async (tx) => ({
      updated: await tx.organization.updateMany({
        where: { id: org2.id },
        data: { name: 'pwned' },
      }),
      deleted: await tx.team.deleteMany({ where: { id: team2.id } }),
      moved: await tx.organization.updateMany({
        where: { id: org1.id },
        data: { name: 'renamed' },
      }),
    }));
    assert.equal(result.updated.count, 0);
    assert.equal(result.deleted.count, 0);
    assert.equal(result.moved.count, 1);
    const org2Now = await withDbContext(db, { tenantId: T2 }, (tx) =>
      tx.organization.findUnique({ where: { id: org2.id } }),
    );
    assert.equal(org2Now.name, `rls-t2-${tag}`);
    // re-homing a row into another tenant is rejected
    await assert.rejects(
      withDbContext(
        db,
        { tenantId: T1 },
        (tx) =>
          tx.$executeRaw`UPDATE organizations SET tenant_id = ${T2}::uuid WHERE id = ${org1.id}::uuid`,
      ),
    );
  });

  it('composite foreign keys forbid cross-tenant references', async () => {
    // team_members(tenant_id, team_id) -> teams(tenant_id, id): T2 row pointing at T1's team
    await assert.rejects(
      withDbContext(db, { tenantId: T2 }, (tx) =>
        tx.teamMember.create({ data: { tenantId: T2, teamId: team1.id, userId: u2.id } }),
      ),
    );
    // member_roles scoped to an organization of another tenant
    await assert.rejects(
      withDbContext(db, { tenantId: T2 }, (tx) =>
        tx.memberRole.create({
          data: {
            tenantId: T2,
            roleKey: 'organization.admin',
            scope: 'ORGANIZATION',
            userId: u2.id,
            organizationId: org1.id,
            principalKey: u2.id,
            scopeKey: org1.id,
          },
        }),
      ),
    );
  });

  it('role assignment integrity is enforced by the database', async () => {
    // role scope must match assignment scope (composite FK to roles(key, scope))
    await assert.rejects(
      withDbContext(db, { tenantId: T1 }, (tx) =>
        tx.memberRole.create({
          data: {
            tenantId: T1,
            roleKey: 'team.member',
            scope: 'TENANT',
            userId: u1.id,
            principalKey: u1.id,
            scopeKey: T1,
          },
        }),
      ),
    );
    // inconsistent denormalised keys violate CHECK constraints
    await assert.rejects(
      withDbContext(db, { tenantId: T1 }, (tx) =>
        tx.memberRole.create({
          data: {
            tenantId: T1,
            roleKey: 'tenant.admin',
            scope: 'TENANT',
            userId: u1.id,
            principalKey: u2.id,
            scopeKey: T1,
          },
        }),
      ),
      /member_roles_principal_key/,
    );
  });

  it('tenant context never leaks to the next use of a pooled connection', async () => {
    for (let i = 0; i < 20; i += 1) {
      await withDbContext(db, { tenantId: i % 2 ? T1 : T2 }, (tx) => tx.team.count());
      assert.equal(await db.team.count({ where: { tenantId: { in: [T1, T2] } } }), 0);
    }
  });

  it('rejects non-UUID context values before touching the database', async () => {
    await assert.rejects(
      withDbContext(db, { tenantId: "x' OR 1=1 --" }, async () => 1),
      InvalidDbContextError,
    );
  });

  it('the audit log is append-only for the runtime role', async () => {
    await assert.rejects(
      withDbContext(
        db,
        { tenantId: T1 },
        (tx) => tx.$executeRaw`UPDATE audit_logs SET action = 'x' WHERE tenant_id = ${T1}::uuid`,
      ),
      /permission denied/,
    );
    await assert.rejects(
      withDbContext(
        db,
        { tenantId: T1 },
        (tx) => tx.$executeRaw`DELETE FROM audit_logs WHERE tenant_id = ${T1}::uuid`,
      ),
      /permission denied/,
    );
  });

  it('the RBAC catalogue is read-only for the runtime role', async () => {
    await assert.rejects(
      db.$executeRaw`INSERT INTO roles (key, name, description, scope) VALUES ('x.evil', 'x', 'x', 'TENANT')`,
      /permission denied/,
    );
    await assert.rejects(
      db.$executeRaw`INSERT INTO role_permissions (role_key, permission_key) VALUES ('tenant.member', 'tenant.billing.manage')`,
      /permission denied/,
    );
  });

  it('every tenant-owned table has RLS enabled and forced (meta-test)', async () => {
    const rows = await db.$queryRaw`
      SELECT c.relname AS table, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      WHERE c.relkind = 'r'
        AND (c.relname = 'tenants'
             OR EXISTS (SELECT 1 FROM pg_attribute a
                        WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped))
      ORDER BY 1`;
    const tables = rows.map((r) => r.table);
    for (const expected of ['tenants', ...TENANT_TABLES])
      assert.ok(tables.includes(expected), `${expected} not found`);
    for (const row of rows) {
      assert.ok(
        row.enabled && row.forced,
        `${row.table}: RLS enabled=${row.enabled} forced=${row.forced}`,
      );
    }
  });

  it('only SELECT policies may use widened visibility rules (meta-test)', async () => {
    const policies = await db.$queryRaw`
      SELECT tablename, policyname, cmd, coalesce(qual, '') AS qual, coalesce(with_check, '') AS with_check
      FROM pg_policies WHERE schemaname = 'public'`;
    assert.ok(policies.length > 0);
    for (const p of policies) {
      if (p.cmd === 'SELECT') continue;
      const text = `${p.qual} ${p.with_check}`;
      assert.ok(
        !text.includes('app_current_user_id') && !text.includes('PUBLIC'),
        `${p.tablename}.${p.policyname} (${p.cmd}) uses a read-only visibility rule for writes`,
      );
    }
  });

  it('the database RBAC catalogue matches packages/shared-types', async () => {
    const permissions = (await db.permission.findMany({ select: { key: true } }))
      .map((p) => p.key)
      .sort();
    assert.deepEqual(permissions, Object.keys(PERMISSION_DESCRIPTIONS).sort());
    const roles = await db.role.findMany({
      include: { permissions: true },
      orderBy: { key: 'asc' },
    });
    const fromDb = roles.map((r) => ({
      key: r.key,
      scope: r.scope,
      permissions: r.permissions.map((p) => p.permissionKey).sort(),
    }));
    const fromCode = [...SYSTEM_ROLES]
      .map((r) => ({ key: r.key, scope: r.scope, permissions: [...r.permissions].sort() }))
      .sort((a, b) => a.key.localeCompare(b.key));
    assert.deepEqual(fromDb, fromCode);
  });

  describe('repositories', () => {
    let instanceId;
    let privateRepo;
    let publicRepo;
    const repoData = (tenantId, org, name, visibility, forgejoRepoId) => ({
      tenantId,
      organizationId: org.id,
      ownerSlug: org.slug,
      name,
      nameKey: name.toLowerCase(),
      visibility,
      gitInstanceId: instanceId,
      forgejoRepoId,
      forgejoOwner: org.slug,
      forgejoName: name,
    });

    before(async () => {
      instanceId = (
        await db.gitInstance.upsert({
          where: { name: 'shared' },
          create: { name: 'shared', kind: 'SHARED', baseUrl: 'http://forgejo:3000' },
          update: {},
        })
      ).id;
      const base = 900_000_000 + Math.floor(Math.random() * 1_000_000);
      privateRepo = await withDbContext(db, { tenantId: T1 }, (tx) =>
        tx.repository.create({ data: repoData(T1, org1, 'private-rules', 'PRIVATE', base) }),
      );
      publicRepo = await withDbContext(db, { tenantId: T2 }, (tx) =>
        tx.repository.create({ data: repoData(T2, org2, 'public-rules', 'PUBLIC', base + 1) }),
      );
    });

    const visible = (ctx) =>
      withDbContext(db, ctx, async (tx) =>
        (
          await tx.repository.findMany({
            where: { id: { in: [privateRepo.id, publicRepo.id] } },
            select: { name: true },
          })
        )
          .map((r) => r.name)
          .sort(),
      );

    it('without context only PUBLIC repositories are visible (anonymous git gateway)', async () => {
      assert.deepEqual(await visible({}), ['public-rules']);
    });

    it("a user context adds the private repositories of the user's own tenants", async () => {
      assert.deepEqual(await visible({ userId: u1.id }), ['private-rules', 'public-rules']);
      assert.deepEqual(await visible({ userId: u2.id }), ['public-rules']);
    });

    it('a tenant context is strict: public repositories of other tenants are not mixed in', async () => {
      assert.deepEqual(await visible({ tenantId: T1 }), ['private-rules']);
      assert.deepEqual(await visible({ tenantId: T2, userId: u1.id }), ['public-rules']);
    });

    it('public visibility never allows writes from other tenants', async () => {
      const result = await withDbContext(db, { tenantId: T1 }, (tx) =>
        tx.repository.updateMany({ where: { id: publicRepo.id }, data: { description: 'pwned' } }),
      );
      assert.equal(result.count, 0);
      const noCtx = await withDbContext(db, {}, async (tx) => ({
        updated: await tx.repository.updateMany({
          where: { id: publicRepo.id },
          data: { description: 'pwned' },
        }),
        deleted: await tx.repository.deleteMany({ where: { id: publicRepo.id } }),
      }));
      assert.deepEqual([noCtx.updated.count, noCtx.deleted.count], [0, 0]);
      const userCtx = await withDbContext(db, { userId: u1.id }, async (tx) => ({
        updated: await tx.repository.updateMany({
          where: { id: privateRepo.id },
          data: { description: 'x' },
        }),
        deleted: await tx.repository.deleteMany({ where: { id: privateRepo.id } }),
      }));
      assert.deepEqual([userCtx.updated.count, userCtx.deleted.count], [0, 0]);
      await assert.rejects(
        withDbContext(db, { tenantId: T1 }, (tx) =>
          tx.repository.create({ data: repoData(T2, org2, 'smuggled', 'PRIVATE', 1) }),
        ),
        /row-level security/,
      );
    });

    it('a repository cannot change tenant without an explicit transfer declaration', async () => {
      await assert.rejects(
        withDbContext(db, { tenantId: T1 }, (tx) =>
          tx.repository.updateMany({
            where: { id: privateRepo.id },
            data: { tenantId: T2, organizationId: org2.id, ownerSlug: org2.slug },
          }),
        ),
        /row-level security/,
      );
    });

    it('a transfer declaration only allows moving own rows to the declared tenant', async () => {
      const T3 = randomUUID();
      // declared target T3, but the row is moved to T2 -> rejected
      await assert.rejects(
        withDbContext(db, { tenantId: T1 }, async (tx) => {
          await allowRepositoryTransferTo(tx, T3);
          return tx.repository.updateMany({
            where: { id: privateRepo.id },
            data: { tenantId: T2, organizationId: org2.id, ownerSlug: org2.slug },
          });
        }),
        /row-level security/,
      );
      // rows of another tenant are not affected even with a declaration
      const foreign = await withDbContext(db, { tenantId: T1 }, async (tx) => {
        await allowRepositoryTransferTo(tx, T1);
        return tx.repository.updateMany({
          where: { id: publicRepo.id },
          data: { description: 'stolen' },
        });
      });
      assert.equal(foreign.count, 0);
      // the declaration does not survive the transaction
      assert.deepEqual(await visible({ tenantId: T1 }), ['private-rules']);
    });

    it('a declared transfer moves the row within one transaction (rolled back here)', async () => {
      const marker = new Error('rollback');
      await assert.rejects(
        db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT set_config('app.tenant_id', ${T1}, true), set_config('app.user_id', '', true)`;
          await allowRepositoryTransferTo(tx, T2);
          const moved = await tx.repository.updateMany({
            where: { id: privateRepo.id },
            data: { tenantId: T2, organizationId: org2.id, ownerSlug: org2.slug },
          });
          assert.equal(moved.count, 1);
          throw marker;
        }),
        (error) => error === marker,
      );
      assert.deepEqual(await visible({ tenantId: T1 }), ['private-rules']);
    });

    it('rule index rows are tenant-isolated and versions are immutable', async () => {
      const rule = await withDbContext(db, { tenantId: T1 }, async (tx) => {
        const r = await tx.rule.create({
          data: {
            tenantId: T1,
            repositoryId: privateRepo.id,
            ruleUid: `rule-${tag}`,
            path: 'r.yml',
            format: 'SIGMA',
            name: 'r',
            queryLanguage: 'sigma',
            queryText: 'x',
            validationStatus: 'VALID',
            blobSha: 'a'.repeat(40),
          },
        });
        await tx.ruleVersion.create({
          data: {
            tenantId: T1,
            ruleId: r.id,
            commitSha: 'b'.repeat(40),
            blobSha: 'a'.repeat(40),
            path: 'r.yml',
            document: {},
            validationStatus: 'VALID',
          },
        });
        await tx.ruleMetadata.create({
          data: { tenantId: T1, ruleId: r.id, kind: 'TECHNIQUE', value: 'T1003' },
        });
        return r;
      });
      const fromT2 = await withDbContext(db, { tenantId: T2 }, async (tx) => [
        await tx.rule.count({ where: { id: rule.id } }),
        await tx.ruleVersion.count({ where: { ruleId: rule.id } }),
        await tx.ruleMetadata.count({ where: { ruleId: rule.id } }),
      ]);
      assert.deepEqual(fromT2, [0, 0, 0]);
      assert.deepEqual(
        await withDbContext(db, {}, (tx) => tx.rule.count({ where: { id: rule.id } })),
        0,
      );
      await assert.rejects(
        withDbContext(
          db,
          { tenantId: T1 },
          (tx) =>
            tx.$executeRaw`UPDATE rule_versions SET path = 'x' WHERE rule_id = ${rule.id}::uuid`,
        ),
        /permission denied/,
      );
      // composite FK: a rule cannot point at another tenant's repository
      await assert.rejects(
        withDbContext(db, { tenantId: T2 }, (tx) =>
          tx.rule.create({
            data: {
              tenantId: T2,
              repositoryId: privateRepo.id,
              ruleUid: `x-${tag}`,
              path: 'x.yml',
              format: 'SIGMA',
              name: 'x',
              queryLanguage: 'sigma',
              queryText: 'x',
              validationStatus: 'VALID',
              blobSha: 'a'.repeat(40),
            },
          }),
        ),
      );
    });

    it('reference data is read-only for the runtime role', async () => {
      await assert.rejects(
        db.$executeRaw`DELETE FROM mitre_techniques WHERE id = 'T1003'`,
        /permission denied/,
      );
      await assert.rejects(
        db.$executeRaw`UPDATE mitre_tactics SET name = 'x'`,
        /permission denied/,
      );
      assert.ok((await db.mitreTechnique.count()) > 500);
    });

    it('owner_slug must match the organization slug (composite FK)', async () => {
      await assert.rejects(
        withDbContext(db, { tenantId: T1 }, (tx) =>
          tx.repository.create({
            data: { ...repoData(T1, org1, 'spoofed', 'PRIVATE', 2), ownerSlug: org2.slug },
          }),
        ),
      );
    });

    it('repository names are validated by the database', async () => {
      await assert.rejects(
        withDbContext(db, { tenantId: T1 }, (tx) =>
          tx.repository.create({ data: repoData(T1, org1, 'evil.git', 'PRIVATE', 3) }),
        ),
        /repositories_name_format/,
      );
    });
  });

  describe('query converter tables', () => {
    const conversionData = (tenantId, organizationId, extra = {}) => ({
      tenantId,
      organizationId,
      createdByUserId: null,
      sourceDialect: 'microsoft-sentinel:kql',
      targetDialect: 'splunk:spl',
      mode: 'STRICT',
      sourceQuery: 'DeviceProcessEvents | take 1',
      sourceQuerySha256: 'a'.repeat(64),
      requestHash: 'b'.repeat(64),
      ...extra,
    });
    let conversion;

    before(async () => {
      conversion = await withDbContext(db, { tenantId: T1 }, async (tx) => {
        const c = await tx.conversion.create({ data: conversionData(T1, org1.id) });
        await tx.conversionResult.create({
          data: {
            tenantId: T1,
            conversionId: c.id,
            status: 'SUCCEEDED',
            method: 'deterministic',
            targetQuery: 'x=1',
            reviewRequired: false,
            engineVersion: '0.2.0',
            profileName: 'default',
            profileVersion: '1',
          },
        });
        await tx.fieldMappingSet.create({
          data: { tenantId: T1, organizationId: org1.id, name: `set-${tag}` },
        });
        return c;
      });
    });

    it('conversions, results and field mappings are invisible to other tenants', async () => {
      const seen = await withDbContext(db, { tenantId: T2 }, (tx) =>
        Promise.all([
          tx.conversion.count({ where: { tenantId: T1 } }),
          tx.conversionResult.count({ where: { tenantId: T1 } }),
          tx.fieldMappingSet.count({ where: { tenantId: T1 } }),
        ]),
      );
      assert.deepEqual(seen, [0, 0, 0]);
      const none = await db.conversion.count({ where: { id: conversion.id } });
      assert.equal(none, 0, 'no context, no rows');
      const own = await withDbContext(db, { tenantId: T1 }, (tx) =>
        tx.conversion.count({ where: { id: conversion.id } }),
      );
      assert.equal(own, 1);
    });

    it('rejects cross-tenant writes and references', async () => {
      await assert.rejects(
        withDbContext(db, { tenantId: T2 }, (tx) =>
          tx.conversion.create({ data: conversionData(T1, org1.id) }),
        ),
      );
      // composite FK: a conversion cannot point at another tenant's organization
      await assert.rejects(
        withDbContext(db, { tenantId: T2 }, (tx) =>
          tx.conversion.create({ data: conversionData(T2, org1.id) }),
        ),
      );
      // a result cannot be attached to another tenant's conversion
      await assert.rejects(
        withDbContext(db, { tenantId: T2 }, (tx) =>
          tx.conversionResult.create({
            data: {
              tenantId: T2,
              conversionId: conversion.id,
              status: 'FAILED',
              method: 'none',
              reviewRequired: true,
              engineVersion: 'x',
              profileName: 'x',
              profileVersion: 'x',
            },
          }),
        ),
      );
      const touched = await withDbContext(db, { tenantId: T2 }, (tx) =>
        tx.conversion.updateMany({ where: { id: conversion.id }, data: { status: 'FAILED' } }),
      );
      assert.equal(touched.count, 0);
    });

    it('conversion results are immutable for the runtime role', async () => {
      await assert.rejects(
        withDbContext(
          db,
          { tenantId: T1 },
          (tx) =>
            tx.$executeRaw`UPDATE conversion_results SET target_query = 'y' WHERE conversion_id = ${conversion.id}::uuid`,
        ),
        /permission denied/,
      );
    });

    it('enforces converter invariants in the database', async () => {
      const bad = [
        { sourceDialect: 'not a dialect' },
        { sourceQuerySha256: 'Z'.repeat(64) },
        { idempotencyKey: 'has spaces' },
        { ruleId: randomUUID() }, // rule provenance needs the repository too
      ];
      for (const extra of bad) {
        await assert.rejects(
          withDbContext(db, { tenantId: T1 }, (tx) =>
            tx.conversion.create({ data: conversionData(T1, org1.id, extra) }),
          ),
          JSON.stringify(extra),
        );
      }
      // a failed result must not carry a query; AI output must be reviewed
      for (const data of [
        { status: 'FAILED', method: 'none', targetQuery: 'x', reviewRequired: true },
        { status: 'SUCCEEDED', method: 'ai_assisted', targetQuery: 'x', reviewRequired: false },
      ]) {
        await assert.rejects(
          withDbContext(db, { tenantId: T1 }, async (tx) => {
            const c = await tx.conversion.create({ data: conversionData(T1, org1.id) });
            await tx.conversionResult.create({
              data: {
                tenantId: T1,
                conversionId: c.id,
                engineVersion: 'x',
                profileName: 'x',
                profileVersion: 'x',
                ...data,
              },
            });
          }),
        );
      }
    });

    it('idempotency keys are unique per tenant and user', async () => {
      const key = `k-${tag}`;
      await withDbContext(db, { tenantId: T1 }, (tx) =>
        tx.conversion.create({
          data: conversionData(T1, org1.id, { createdByUserId: u1.id, idempotencyKey: key }),
        }),
      );
      await assert.rejects(
        withDbContext(db, { tenantId: T1 }, (tx) =>
          tx.conversion.create({
            data: conversionData(T1, org1.id, { createdByUserId: u1.id, idempotencyKey: key }),
          }),
        ),
      );
    });
  });

  describe('integration, connector, deployment and webhook tables (Phase 5)', () => {
    const hex = () => randomBytes(32).toString('hex');
    const sha = 'c'.repeat(40);
    const seeded = {};

    const deploymentData = (tenantId, organizationId, integrationId, extra = {}) => ({
      tenantId,
      organizationId,
      integrationId,
      action: 'DEPLOY',
      status: 'PENDING_APPROVAL',
      environment: 'PRODUCTION',
      executionMode: 'DIRECT',
      repositoryId: randomUUID(),
      ruleId: randomUUID(),
      ruleUid: `r-${tag}`,
      ruleName: 'Rule',
      commitSha: sha,
      blobSha: sha,
      dialect: 'splunk:spl',
      queryText: 'index=main',
      requiredApprovals: 1,
      allowSelfApproval: false,
      requestedByUserId: u1.id,
      requestHash: 'd'.repeat(64),
      ...extra,
    });

    async function seed(tenantId, org, label) {
      return withDbContext(db, { tenantId }, async (tx) => {
        const connector = await tx.connector.create({
          data: { tenantId, organizationId: org.id, name: `c-${label}-${tag}` },
        });
        const integration = await tx.integration.create({
          data: {
            tenantId,
            organizationId: org.id,
            name: `i-${label}-${tag}`,
            provider: 'splunk',
            environment: 'PRODUCTION',
            executionMode: 'DIRECT',
            config: { baseUrl: 'https://splunk.example:8089' },
          },
        });
        await tx.integrationCredential.create({
          data: {
            tenantId,
            integrationId: integration.id,
            kind: 'splunk_token',
            ciphertext: 'v1e:k1:a:b:c:d',
            kekId: 'k1',
          },
        });
        const fingerprint = hex();
        const instance = await tx.connectorInstance.create({
          data: {
            tenantId,
            connectorId: connector.id,
            hostname: 'h',
            certSerial: 'abc123',
            certFingerprint: fingerprint,
            certNotAfter: new Date(Date.now() + 3600_000),
          },
        });
        const tokenHash = hex();
        await tx.connectorEnrollmentToken.create({
          data: {
            tenantId,
            connectorId: connector.id,
            tokenHash,
            displayPrefix: 'sep_cet_x',
            expiresAt: new Date(Date.now() + 3600_000),
          },
        });
        await tx.deploymentPolicy.create({
          data: {
            tenantId,
            organizationId: org.id,
            productionApprovals: 1,
            nonProductionApprovals: 0,
          },
        });
        const deployment = await tx.deployment.create({
          data: deploymentData(tenantId, org.id, integration.id),
        });
        await tx.deploymentLog.create({
          data: {
            tenantId,
            deploymentId: deployment.id,
            level: 'info',
            event: 'deployment.requested',
            message: 'x',
          },
        });
        await tx.webhookSubscription.create({
          data: {
            tenantId,
            organizationId: org.id,
            url: 'https://hooks.example/x',
            events: ['deployment.succeeded'],
            secretCiphertext: 'v1e:k1:a:b:c:d',
          },
        });
        return { connector, integration, instance, fingerprint, tokenHash, deployment };
      });
    }

    before(async () => {
      seeded.t1 = await seed(T1, org1, 'a');
      seeded.t2 = await seed(T2, org2, 'b');
    });

    const counts = (tx, tenantId) =>
      Promise.all([
        tx.integration.count({ where: { tenantId } }),
        tx.integrationCredential.count({ where: { tenantId } }),
        tx.connector.count({ where: { tenantId } }),
        tx.connectorInstance.count({ where: { tenantId } }),
        tx.connectorEnrollmentToken.count({ where: { tenantId } }),
        tx.deploymentPolicy.count({ where: { tenantId } }),
        tx.deployment.count({ where: { tenantId } }),
        tx.deploymentLog.count({ where: { tenantId } }),
        tx.webhookSubscription.count({ where: { tenantId } }),
      ]);

    it('every Phase 5 table is invisible across tenants and without context', async () => {
      const foreign = await withDbContext(db, { tenantId: T2 }, (tx) => counts(tx, T1));
      assert.ok(
        foreign.every((n) => n === 0),
        JSON.stringify(foreign),
      );
      const own = await withDbContext(db, { tenantId: T1 }, (tx) => counts(tx, T1));
      assert.ok(
        own.every((n) => n >= 1),
        JSON.stringify(own),
      );
      const none = await withDbContext(db, {}, (tx) => counts(tx, T1));
      assert.ok(
        none.every((n) => n === 0),
        JSON.stringify(none),
      );
    });

    it('rejects cross-tenant writes and composite references', async () => {
      await assert.rejects(
        withDbContext(db, { tenantId: T2 }, (tx) =>
          tx.integration.create({
            data: {
              tenantId: T1,
              organizationId: org1.id,
              name: 'x',
              provider: 'splunk',
              environment: 'STAGING',
              executionMode: 'DIRECT',
            },
          }),
        ),
      );
      // integration of T2 bound to a connector of T1
      await assert.rejects(
        withDbContext(db, { tenantId: T2 }, (tx) =>
          tx.integration.create({
            data: {
              tenantId: T2,
              organizationId: org2.id,
              name: `x-${tag}`,
              provider: 'splunk',
              environment: 'STAGING',
              executionMode: 'CONNECTOR',
              connectorId: seeded.t1.connector.id,
            },
          }),
        ),
      );
      // deployment of T2 targeting an integration of T1
      await assert.rejects(
        withDbContext(db, { tenantId: T2 }, (tx) =>
          tx.deployment.create({ data: deploymentData(T2, org2.id, seeded.t1.integration.id) }),
        ),
      );
      const touched = await withDbContext(db, { tenantId: T2 }, (tx) =>
        tx.integrationCredential.updateMany({ where: { tenantId: T1 }, data: { kind: 'stolen' } }),
      );
      assert.equal(touched.count, 0);
    });

    it('gateway lookups reveal exactly the presented certificate / token, read-only', async () => {
      const found = await withDbContext(db, {}, async (tx) => {
        await setConnectorLookup(tx, { certFingerprint: seeded.t1.fingerprint });
        return tx.connectorInstance.findMany({ select: { id: true, tenantId: true } });
      });
      assert.deepEqual(found, [{ id: seeded.t1.instance.id, tenantId: T1 }]);
      const updated = await withDbContext(db, {}, async (tx) => {
        await setConnectorLookup(tx, { certFingerprint: seeded.t1.fingerprint });
        return tx.connectorInstance.updateMany({ data: { hostname: 'pwned' } });
      });
      assert.equal(updated.count, 0, 'lookup policy is SELECT-only');
      const token = await withDbContext(db, {}, async (tx) => {
        await setConnectorLookup(tx, { enrollmentTokenHash: seeded.t2.tokenHash });
        return Promise.all([
          tx.connectorEnrollmentToken.count(),
          tx.connectorInstance.count(),
          tx.connector.count(),
        ]);
      });
      assert.deepEqual(token, [1, 0, 0]);
      const unknown = await withDbContext(db, {}, async (tx) => {
        await setConnectorLookup(tx, { certFingerprint: hex() });
        return tx.connectorInstance.count();
      });
      assert.equal(unknown, 0);
      await assert.rejects(
        withDbContext(db, {}, (tx) => setConnectorLookup(tx, { certFingerprint: "x' OR '1'='1" })),
        InvalidDbContextError,
      );
    });

    it('the database enforces the approval workflow (defence in depth)', async () => {
      const { deployment } = seeded.t1;
      await assert.rejects(
        withDbContext(db, { tenantId: T1 }, (tx) =>
          tx.deployment.update({ where: { id: deployment.id }, data: { status: 'QUEUED' } }),
        ),
        /required approvals/,
      );
      await assert.rejects(
        withDbContext(db, { tenantId: T1 }, (tx) =>
          tx.deploymentApproval.create({
            data: {
              tenantId: T1,
              deploymentId: deployment.id,
              approverUserId: u1.id,
              decision: 'APPROVED',
            },
          }),
        ),
        /own deployment/,
      );
      await assert.rejects(
        withDbContext(db, { tenantId: T1 }, (tx) =>
          tx.deployment.update({
            where: { id: deployment.id },
            data: { queryText: 'index=other' },
          }),
        ),
        /immutable/,
      );
      await withDbContext(db, { tenantId: T1 }, async (tx) => {
        await tx.deploymentApproval.create({
          data: {
            tenantId: T1,
            deploymentId: deployment.id,
            approverUserId: u2.id,
            decision: 'APPROVED',
          },
        });
        await tx.deployment.update({ where: { id: deployment.id }, data: { status: 'QUEUED' } });
        await tx.deployment.update({
          where: { id: deployment.id },
          data: { status: 'SUCCEEDED', completedAt: new Date() },
        });
      });
      await assert.rejects(
        withDbContext(db, { tenantId: T1 }, (tx) =>
          tx.deployment.update({ where: { id: deployment.id }, data: { status: 'FAILED' } }),
        ),
        /final/,
      );
      // production deployments cannot be created as already approved or without approvals
      await assert.rejects(
        withDbContext(db, { tenantId: T1 }, (tx) =>
          tx.deployment.create({
            data: deploymentData(T1, org1.id, seeded.t1.integration.id, { status: 'QUEUED' }),
          }),
        ),
      );
      await assert.rejects(
        withDbContext(db, { tenantId: T1 }, (tx) =>
          tx.deployment.create({
            data: deploymentData(T1, org1.id, seeded.t1.integration.id, { requiredApprovals: 0 }),
          }),
        ),
      );
      await assert.rejects(
        withDbContext(db, { tenantId: T1 }, (tx) =>
          tx.deploymentPolicy.update({
            where: { tenantId_organizationId: { tenantId: T1, organizationId: org1.id } },
            data: { productionApprovals: 0 },
          }),
        ),
      );
    });

    it('deployment logs, approvals and integration events are append-only', async () => {
      for (const statement of [
        `UPDATE deployment_logs SET message = 'x'`,
        `DELETE FROM deployment_logs`,
        `UPDATE deployment_approvals SET decision = 'REJECTED'`,
        `DELETE FROM deployment_approvals`,
        `UPDATE integration_events SET type = 'x'`,
      ]) {
        await assert.rejects(
          withDbContext(db, { tenantId: T1 }, (tx) => tx.$executeRawUnsafe(statement)),
          /permission denied/,
          statement,
        );
      }
    });

    it('connector maintenance functions return only ids, never rows', async () => {
      await withDbContext(db, { tenantId: T1 }, (tx) =>
        tx.connector.update({
          where: { id: seeded.t1.connector.id },
          data: { health: 'ONLINE', lastSeenAt: new Date(Date.now() - 3600_000) },
        }),
      );
      const rows = await withDbContext(
        db,
        {},
        (tx) => tx.$queryRaw`SELECT * FROM app_stale_connectors(90)`,
      );
      const mine = rows.filter((r) => r.connector_id === seeded.t1.connector.id);
      assert.equal(mine.length, 1);
      assert.deepEqual(Object.keys(mine[0]).sort(), ['connector_id', 'tenant_id']);
      const direct = await withDbContext(db, {}, (tx) => tx.connector.count());
      assert.equal(direct, 0, 'the runtime role still sees no connector rows without context');
    });
  });

  describe('commercial layer and enterprise identity tables (Phase 6)', () => {
    const hex = () => randomBytes(32).toString('hex');
    const seeded = {};

    async function seed(tenantId, label) {
      const sa = await db.user.create({
        data: { username: `svc-rls${label}${tag}`, kind: 'SERVICE_ACCOUNT' },
      });
      return withDbContext(db, { tenantId }, async (tx) => {
        const plan = await tx.plan.findUnique({ where: { key: 'team' } });
        const subscription = await tx.subscription.create({
          data: {
            tenantId,
            planId: plan.id,
            status: 'ACTIVE',
            provider: 'signed-webhook',
            providerSubscriptionRef: `sub_rls_${label}_${tag}`,
            currentPeriodStart: new Date(),
            currentPeriodEnd: new Date(Date.now() + 86_400_000),
          },
        });
        await tx.entitlementOverride.create({
          data: { tenantId, featureKey: 'seats.max', value: 7n, reason: 'rls' },
        });
        await tx.usageRecord.create({
          data: {
            tenantId,
            metric: 'conversions',
            periodStart: new Date(Date.UTC(2026, 10, 1)),
            quantity: 3n,
          },
        });
        await tx.tenantMember.create({ data: { tenantId, userId: sa.id } });
        const account = await tx.serviceAccount.create({
          data: { tenantId, userId: sa.id, name: `sa-${label}` },
        });
        const keyHash = hex();
        await tx.apiKey.create({
          data: {
            tenantId,
            serviceAccountId: account.id,
            name: 'k',
            keyHash,
            displayPrefix: 'sep_key_x',
          },
        });
        const scimHash = hex();
        await tx.scimToken.create({
          data: { tenantId, name: 's', tokenHash: scimHash, displayPrefix: 'sep_scim_x' },
        });
        await tx.tenantSecurityPolicy.create({ data: { tenantId, requireMfa: false } });
        return { sa, account, keyHash, scimHash, subscription };
      });
    }

    before(async () => {
      seeded.t1 = await seed(T1, 'a');
      seeded.t2 = await seed(T2, 'b');
    });

    const counts = (tx, tenantId) =>
      Promise.all([
        tx.subscription.count({ where: { tenantId } }),
        tx.entitlementOverride.count({ where: { tenantId } }),
        tx.usageRecord.count({ where: { tenantId } }),
        tx.serviceAccount.count({ where: { tenantId } }),
        tx.apiKey.count({ where: { tenantId } }),
        tx.scimToken.count({ where: { tenantId } }),
        tx.tenantSecurityPolicy.count({ where: { tenantId } }),
      ]);

    it('every Phase 6 tenant table is invisible across tenants and without context', async () => {
      const foreign = await withDbContext(db, { tenantId: T2 }, (tx) => counts(tx, T1));
      assert.ok(
        foreign.every((n) => n === 0),
        JSON.stringify(foreign),
      );
      const own = await withDbContext(db, { tenantId: T1 }, (tx) => counts(tx, T1));
      assert.ok(
        own.every((n) => n >= 1),
        JSON.stringify(own),
      );
      const none = await withDbContext(db, {}, (tx) => counts(tx, T1));
      assert.ok(
        none.every((n) => n === 0),
        JSON.stringify(none),
      );
    });

    it('secret lookups reveal exactly the presented key, token or billing reference (read-only)', async () => {
      const key = await withDbContext(db, {}, async (tx) => {
        await setSecretLookup(tx, { apiKeyHash: seeded.t1.keyHash });
        return Promise.all([
          tx.apiKey.findMany({ select: { tenantId: true } }),
          tx.serviceAccount.count(),
          tx.scimToken.count(),
        ]);
      });
      assert.deepEqual(key, [[{ tenantId: T1 }], 0, 0]);
      const touched = await withDbContext(db, {}, async (tx) => {
        await setSecretLookup(tx, { apiKeyHash: seeded.t1.keyHash });
        return tx.apiKey.updateMany({ data: { revokedAt: new Date() } });
      });
      assert.equal(touched.count, 0);
      const scim = await withDbContext(db, {}, async (tx) => {
        await setSecretLookup(tx, { scimTokenHash: seeded.t2.scimHash });
        return tx.scimToken.findMany({ select: { tenantId: true } });
      });
      assert.deepEqual(scim, [{ tenantId: T2 }]);
      const billing = await withDbContext(db, {}, async (tx) => {
        await setSecretLookup(tx, { billingSubscriptionRef: `sub_rls_b_${tag}` });
        return tx.subscription.findMany({ select: { tenantId: true } });
      });
      assert.deepEqual(billing, [{ tenantId: T2 }]);
      await assert.rejects(
        withDbContext(db, {}, (tx) =>
          setSecretLookup(tx, { billingSubscriptionRef: "x' OR 1=1 --" }),
        ),
        InvalidDbContextError,
      );
    });

    it('allows only one current subscription per tenant', async () => {
      await assert.rejects(
        withDbContext(db, { tenantId: T1 }, async (tx) => {
          const plan = await tx.plan.findUnique({ where: { key: 'community' } });
          await tx.subscription.create({
            data: {
              tenantId: T1,
              planId: plan.id,
              status: 'ACTIVE',
              provider: 'manual',
              currentPeriodStart: new Date(),
              currentPeriodEnd: new Date(Date.now() + 1000),
            },
          });
        }),
      );
    });

    it('service-account users never get IdP identities, operator rights, ownership or a second tenant', async () => {
      const { sa } = seeded.t1;
      await assert.rejects(
        db.externalIdentity.create({
          data: { userId: sa.id, issuer: 'https://idp.test', subject: `s-${tag}` },
        }),
        /not allowed for service accounts/,
      );
      await assert.rejects(
        withDbContext(db, { tenantId: T1 }, (tx) =>
          tx.memberRole.create({
            data: {
              tenantId: T1,
              roleKey: 'tenant.owner',
              scope: 'TENANT',
              userId: sa.id,
              principalKey: sa.id,
              scopeKey: T1,
            },
          }),
        ),
        /cannot own/,
      );
      await assert.rejects(
        withDbContext(db, { tenantId: T2 }, (tx) =>
          tx.tenantMember.create({ data: { tenantId: T2, userId: sa.id } }),
        ),
        /exactly one tenant/,
      );
      await assert.rejects(
        withDbContext(db, { tenantId: T1 }, (tx) =>
          tx.serviceAccount.create({ data: { tenantId: T1, userId: u1.id, name: `human-${tag}` } }),
        ),
        /SERVICE_ACCOUNT/,
      );
    });

    it('platform operators cannot be granted by the runtime role', async () => {
      await assert.rejects(
        db.platformOperator.create({ data: { userId: u1.id } }),
        /permission denied/,
      );
    });

    it('audit retention never deletes records younger than 30 days', async () => {
      await assert.rejects(
        withDbContext(
          db,
          {},
          (tx) => tx.$queryRaw`SELECT app_purge_audit_logs(${T1}::uuid, now() - interval '1 day')`,
        ),
        /at least 30 days/,
      );
      const rows = await withDbContext(
        db,
        {},
        (tx) =>
          tx.$queryRaw`SELECT app_purge_audit_logs(${T1}::uuid, now() - interval '31 days') AS removed`,
      );
      assert.equal(Number(rows[0].removed), 0);
      const own = await withDbContext(db, { tenantId: T1 }, (tx) =>
        tx.auditLog.count({ where: { tenantId: T1 } }),
      );
      assert.ok(own >= 1, 'recent records are kept');
      const ids = await withDbContext(
        db,
        {},
        (tx) => tx.$queryRaw`SELECT * FROM app_tenant_ids(NULL, 1000)`,
      );
      assert.deepEqual(Object.keys(ids[0]), ['tenant_id']);
    });
  });
});
