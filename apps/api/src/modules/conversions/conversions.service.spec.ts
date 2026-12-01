import type { EntitlementService } from '../entitlements/entitlement.service';
import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ConverterProtocolError,
  ConverterUnavailableError,
  type ConverterClient,
} from '@sep/api-contracts';
import { ConversionJobName } from '@sep/shared-types';
import type { Queue } from 'bullmq';
import type { AuthorizationContext, RequestMeta } from '../../common/auth/principal';
import type { DatabaseService } from '../../infrastructure/database/database.service';
import type { AuditService } from '../audit/audit.service';
import type { AuthorizationService } from '../authorization/authorization.service';
import { ConversionsService } from './conversions.service';
import type { CreateConversionDto } from './dto/conversions.dto';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ORG = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const authz = { tenantId: TENANT, organizationId: ORG } as AuthorizationContext;
const actor = { userId: USER } as never;
const meta: RequestMeta = { requestId: 'req-1', ipAddress: '127.0.0.1' } as RequestMeta;

function setup(
  overrides: { existing?: Record<string, unknown> | null; queueFails?: boolean } = {},
) {
  const created: Record<string, unknown>[] = [];
  const updates: unknown[] = [];
  const tx = {
    conversion: {
      findUnique: jest.fn(async () => overrides.existing ?? null),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: '44444444-4444-4444-8444-444444444444',
          status: 'QUEUED',
          createdAt: new Date('2026-11-21T00:00:00Z'),
          startedAt: null,
          completedAt: null,
          errorCode: null,
          result: null,
          ...data,
        };
        created.push(row);
        return row;
      }),
      updateMany: jest.fn(async (args: unknown) => {
        updates.push(args);
        return { count: 1 };
      }),
    },
    fieldMappingSet: { findFirst: jest.fn(async () => null) },
    rule: { findFirst: jest.fn(async () => null) },
  };
  const db = {
    tenant: jest.fn(async (_t: string, _u: string, fn: (t: typeof tx) => unknown) => fn(tx)),
  } as unknown as DatabaseService;
  const audit = { record: jest.fn(async () => undefined) } as unknown as AuditService;
  const authorization = {
    assertInTx: jest.fn(async () => authz),
  } as unknown as AuthorizationService;
  const queue = {
    add: jest.fn(async () => {
      if (overrides.queueFails) throw new Error('redis down');
      return {};
    }),
  } as unknown as Queue;
  const converter = {
    validate: jest.fn(),
    dialects: jest.fn(async () => ({ dialects: [], modes: [] })),
  } as unknown as ConverterClient;
  const entitlements = {
    consumeMonthlyInTx: jest.fn(async () => undefined),
  } as unknown as EntitlementService;
  const service = new ConversionsService(db, authorization, audit, queue, converter, entitlements);
  return { service, tx, created, updates, audit, queue, converter, authorization };
}

const QUERY_DTO: CreateConversionDto = {
  sourceDialect: 'microsoft-sentinel:kql',
  targetDialect: 'splunk:spl',
  query: 'DeviceProcessEvents | take 1',
};

describe('ConversionsService.create', () => {
  it('requires exactly one source and a dialect for raw queries', async () => {
    const { service } = setup();
    await expect(
      service.create(authz, actor, { targetDialect: 'splunk:spl' }, undefined, meta),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create(
        authz,
        actor,
        { ...QUERY_DTO, rule: { repositoryId: TENANT, ruleId: TENANT } },
        undefined,
        meta,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create(authz, actor, { targetDialect: 'splunk:spl', query: 'x' }, undefined, meta),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create(
        authz,
        actor,
        { ...QUERY_DTO, targetDialect: QUERY_DTO.sourceDialect! },
        undefined,
        meta,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('stores a queued conversion, audits it without the query and enqueues by id', async () => {
    const { service, created, audit, queue } = setup();
    const { conversion, replayed } = await service.create(authz, actor, QUERY_DTO, 'key-1', meta);
    expect(replayed).toBe(false);
    expect(conversion.status).toBe('QUEUED');
    expect(conversion.mode).toBe('strict');
    expect(created[0]).toMatchObject({
      tenantId: TENANT,
      organizationId: ORG,
      idempotencyKey: 'key-1',
    });
    expect(created[0]?.sourceQuerySha256).toMatch(/^[0-9a-f]{64}$/);
    const auditCall = JSON.stringify((audit.record as jest.Mock).mock.calls[0]);
    expect(auditCall).not.toContain('DeviceProcessEvents');
    expect(queue.add).toHaveBeenCalledWith(
      ConversionJobName.RUN,
      expect.objectContaining({ tenantId: TENANT, payload: { conversionId: conversion.id } }),
      { jobId: conversion.id },
    );
  });

  it('replays the same request for the same idempotency key without enqueuing again', async () => {
    const first = setup();
    await first.service.create(authz, actor, QUERY_DTO, 'key-1', meta);
    const stored = first.created[0]!;
    const second = setup({ existing: stored });
    const { conversion, replayed } = await second.service.create(
      authz,
      actor,
      QUERY_DTO,
      'key-1',
      meta,
    );
    expect(replayed).toBe(true);
    expect(conversion.id).toBe(stored.id);
    expect(second.queue.add).not.toHaveBeenCalled();
    expect(second.tx.conversion.create).not.toHaveBeenCalled();
  });

  it('rejects a reused idempotency key with a different body', async () => {
    const first = setup();
    await first.service.create(authz, actor, QUERY_DTO, 'key-1', meta);
    const second = setup({ existing: first.created[0]! });
    await expect(
      second.service.create(authz, actor, { ...QUERY_DTO, mode: 'best_effort' }, 'key-1', meta),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
    await expect(
      second.service.create(authz, actor, { ...QUERY_DTO, query: 'Other' }, 'key-1', meta),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('marks the conversion failed and answers 503 when the queue is down', async () => {
    const { service, updates } = setup({ queueFails: true });
    await expect(service.create(authz, actor, QUERY_DTO, undefined, meta)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(JSON.stringify(updates[0])).toContain('queue.unavailable');
  });

  it('checks repository read access and rejects unsupported rule languages', async () => {
    const ctx = setup();
    ctx.tx.rule.findFirst.mockResolvedValueOnce({
      id: 'r',
      queryLanguage: 'aql',
      dialect: null,
      queryText: 'SELECT 1',
      currentCommitSha: 'abc',
    } as never);
    await expect(
      ctx.service.create(
        authz,
        actor,
        { targetDialect: 'splunk:spl', rule: { repositoryId: ORG, ruleId: TENANT } },
        undefined,
        meta,
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(ctx.authorization.assertInTx).toHaveBeenCalledWith(
      expect.anything(),
      USER,
      { tenantId: TENANT, repositoryId: ORG },
      'repository.read',
    );
  });

  it('converts a stored rule with its default dialect and commit provenance', async () => {
    const ctx = setup();
    ctx.tx.rule.findFirst.mockResolvedValueOnce({
      id: 'rule-1',
      queryLanguage: 'kql',
      dialect: null,
      queryText: 'DeviceProcessEvents | take 1',
      currentCommitSha: 'c0ffee',
    } as never);
    const { conversion } = await ctx.service.create(
      authz,
      actor,
      { targetDialect: 'splunk:spl', rule: { repositoryId: ORG, ruleId: TENANT } },
      undefined,
      meta,
    );
    expect(conversion.sourceDialect).toBe('microsoft-sentinel:kql');
    expect(conversion.source).toEqual({
      type: 'rule',
      repositoryId: ORG,
      ruleId: 'rule-1',
      commitSha: 'c0ffee',
    });
  });
});

describe('ConversionsService converter calls', () => {
  it('maps converter outages to 503 and unknown dialects to 422', async () => {
    const ctx = setup();
    (ctx.converter.validate as jest.Mock).mockRejectedValueOnce(
      new ConverterUnavailableError('down'),
    );
    await expect(
      ctx.service.validateQuery({ dialect: 'splunk:spl', query: 'x' }, 'r'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    (ctx.converter.validate as jest.Mock).mockRejectedValueOnce(
      new ConverterProtocolError('x', 400, 'UNSUPPORTED_DIALECT'),
    );
    await expect(
      ctx.service.validateQuery({ dialect: 'ibm:aql', query: 'x' }, 'r'),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('caches the dialect catalogue', async () => {
    const ctx = setup();
    await ctx.service.dialects('a');
    await ctx.service.dialects('b');
    expect(ctx.converter.dialects).toHaveBeenCalledTimes(1);
  });
});
