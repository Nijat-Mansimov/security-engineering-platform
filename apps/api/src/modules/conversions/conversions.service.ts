import { createHash } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ConverterClient,
  ConverterProtocolError,
  type ConverterDialects,
  type ValidationOutcome,
} from '@sep/api-contracts';
import {
  ConversionMode,
  ConversionStatus,
  isUniqueViolation,
  type Conversion,
  type ConversionResult,
  type DbTransaction,
} from '@sep/database';
import {
  EntitlementKey,
  ConversionJobName,
  ErrorCode,
  Permission,
  QueueName,
  converterDialectFor,
  createJobEnvelope,
} from '@sep/shared-types';
import type { Queue } from 'bullmq';
import type {
  AuthenticatedPrincipal,
  AuthorizationContext,
  RequestMeta,
} from '../../common/auth/principal';
import { afterCursor, decodeCursor, toPage, type Page } from '../../common/pagination/pagination';
import {
  CONVERTER_CLIENT,
  converterUnavailable,
} from '../../infrastructure/converter/converter.module';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { AuditAction, AuditService } from '../audit/audit.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import { AuthorizationService } from '../authorization/authorization.service';
import type {
  ConversionListQueryDto,
  CreateConversionDto,
  ValidateQueryDto,
} from './dto/conversions.dto';

const MODE_TO_DB = {
  strict: ConversionMode.STRICT,
  assisted: ConversionMode.ASSISTED,
  best_effort: ConversionMode.BEST_EFFORT,
} as const;
const MODE_FROM_DB: Record<ConversionMode, string> = {
  STRICT: 'strict',
  ASSISTED: 'assisted',
  BEST_EFFORT: 'best_effort',
};
const DIALECTS_TTL_MS = 5 * 60 * 1000;

export interface ConversionView {
  id: string;
  organizationId: string;
  sourceDialect: string;
  targetDialect: string;
  mode: string;
  status: ConversionStatus;
  source:
    | { type: 'query' }
    | { type: 'rule'; repositoryId: string; ruleId: string; commitSha: string | null };
  sourceQuery: string;
  fieldMappingSetId: string | null;
  options: unknown;
  errorCode: string | null;
  createdByUserId: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  result: ResultView | null;
}

export interface ResultView {
  status: ConversionStatus;
  method: string;
  query: string | null;
  warnings: unknown;
  unsupported: unknown;
  fieldMappings: unknown;
  semanticDifferences: unknown;
  validation: unknown;
  reviewRequired: boolean;
  error: unknown;
  logicalSource: string | null;
  ai: { provider: string; model: string | null } | null;
  engineVersion: string;
  profile: { name: string; version: string };
  createdAt: string;
}

/**
 * Query conversions (ADR-0014). Requests are stored and executed
 * asynchronously by the worker; the API never waits for the converter.
 */
@Injectable()
export class ConversionsService {
  private readonly logger = new Logger(ConversionsService.name);
  private dialectCache: { at: number; value: ConverterDialects } | null = null;

  constructor(
    private readonly db: DatabaseService,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    @InjectQueue(QueueName.CONVERSION) private readonly queue: Queue,
    @Inject(CONVERTER_CLIENT) private readonly converter: ConverterClient,
    private readonly entitlements: EntitlementService,
  ) {}

  async create(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: CreateConversionDto,
    idempotencyKey: string | undefined,
    meta: RequestMeta,
  ): Promise<{ conversion: ConversionView; replayed: boolean }> {
    if (Boolean(dto.query) === Boolean(dto.rule)) {
      throw new BadRequestException({
        code: ErrorCode.VALIDATION_FAILED,
        message: 'Provide exactly one of "query" or "rule"',
      });
    }
    if (dto.query && !dto.sourceDialect) {
      throw new BadRequestException({
        code: ErrorCode.VALIDATION_FAILED,
        message: '"sourceDialect" is required with "query"',
      });
    }
    const tenantId = authz.tenantId;
    const organizationId = authz.organizationId ?? '';
    const mode = dto.mode ?? 'strict';

    const outcome = await this.db.tenant(tenantId, actor.userId, async (tx) => {
      const source = await this.resolveSource(tx, actor.userId, tenantId, dto);
      if (source.sourceDialect === dto.targetDialect) {
        throw new BadRequestException({
          code: ErrorCode.VALIDATION_FAILED,
          message: 'Source and target dialect are the same',
        });
      }
      if (dto.fieldMappingSetId) {
        const set = await tx.fieldMappingSet.findFirst({
          where: { tenantId, organizationId, id: dto.fieldMappingSetId },
          select: { id: true },
        });
        if (!set) throw new NotFoundException('Field mapping set not found');
      }
      const options = { xqlCaseSensitive: dto.options?.xqlCaseSensitive ?? null };
      const requestHash = sha256(
        JSON.stringify([
          source.sourceDialect,
          dto.targetDialect,
          mode,
          source.query,
          options,
          dto.fieldMappingSetId ?? null,
          source.ruleId,
          source.commitSha,
        ]),
      );

      if (idempotencyKey) {
        const existing = await this.findByKey(tx, tenantId, actor.userId, idempotencyKey);
        if (existing) return this.replay(existing, organizationId, requestHash);
      }

      await this.entitlements.consumeMonthlyInTx(tx, tenantId, EntitlementKey.CONVERSIONS_MONTHLY);
      let conversion: Conversion & { result: ConversionResult | null };
      try {
        conversion = await tx.conversion.create({
          data: {
            tenantId,
            organizationId,
            createdByUserId: actor.userId,
            sourceDialect: source.sourceDialect,
            targetDialect: dto.targetDialect,
            mode: MODE_TO_DB[mode],
            sourceQuery: source.query,
            sourceQuerySha256: sha256(source.query),
            repositoryId: source.repositoryId,
            ruleId: source.ruleId,
            ruleCommitSha: source.commitSha,
            fieldMappingSetId: dto.fieldMappingSetId ?? null,
            options,
            idempotencyKey: idempotencyKey ?? null,
            requestHash,
          },
          include: { result: true },
        });
      } catch (error) {
        if (idempotencyKey && isUniqueViolation(error)) {
          // Concurrent request with the same key won the race.
          throw new ConflictException({
            code: ErrorCode.CONFLICT,
            message: 'A request with this idempotency key is in progress; retry',
          });
        }
        throw error;
      }
      await this.audit.record(
        tx,
        {
          tenantId,
          actorUserId: actor.userId,
          action: AuditAction.CONVERSION_REQUESTED,
          targetType: 'conversion',
          targetId: conversion.id,
          // Never the query itself (tenant content).
          metadata: {
            sourceDialect: conversion.sourceDialect,
            targetDialect: conversion.targetDialect,
            mode,
            ...(source.ruleId ? { ruleId: source.ruleId } : {}),
          },
        },
        meta,
      );
      return { conversion, replayed: false };
    });

    if (!outcome.replayed) {
      await this.enqueue(outcome.conversion, meta.requestId, actor.userId);
    }
    return { conversion: toView(outcome.conversion), replayed: outcome.replayed };
  }

  list(
    authz: AuthorizationContext,
    userId: string,
    query: ConversionListQueryDto,
  ): Promise<Page<ConversionView>> {
    const cursor = decodeCursor(query.cursor);
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const rows = await tx.conversion.findMany({
        where: {
          tenantId: authz.tenantId,
          organizationId: authz.organizationId ?? '',
          ...(query.status ? { status: query.status as ConversionStatus } : {}),
          ...afterCursor(cursor, 'id', 'desc'),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: query.limit + 1,
        include: { result: true },
      });
      return toPage(rows, query.limit, (r) => r, toView);
    });
  }

  get(authz: AuthorizationContext, userId: string, id: string): Promise<ConversionView> {
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const row = await tx.conversion.findFirst({
        where: { tenantId: authz.tenantId, organizationId: authz.organizationId ?? '', id },
        include: { result: true },
      });
      if (!row) throw new NotFoundException();
      return toView(row);
    });
  }

  async validateQuery(dto: ValidateQueryDto, requestId: string): Promise<ValidationOutcome> {
    try {
      return await this.converter.validate(
        {
          dialect: dto.dialect,
          query: dto.query,
          options: { xqlCaseSensitive: dto.options?.xqlCaseSensitive ?? null },
        },
        requestId,
      );
    } catch (error) {
      if (error instanceof ConverterProtocolError && error.code === 'UNSUPPORTED_DIALECT') {
        throw new UnprocessableEntityException({
          code: ErrorCode.UNPROCESSABLE,
          message: 'This dialect is not supported by the converter',
        });
      }
      return converterUnavailable(error);
    }
  }

  async dialects(requestId: string): Promise<ConverterDialects> {
    const now = Date.now();
    if (this.dialectCache && now - this.dialectCache.at < DIALECTS_TTL_MS) {
      return this.dialectCache.value;
    }
    try {
      const value = await this.converter.dialects(requestId);
      this.dialectCache = { at: now, value };
      return value;
    } catch (error) {
      return converterUnavailable(error);
    }
  }

  // ------------------------------------------------------------------ internals

  private async resolveSource(
    tx: DbTransaction,
    userId: string,
    tenantId: string,
    dto: CreateConversionDto,
  ): Promise<{
    sourceDialect: string;
    query: string;
    repositoryId: string | null;
    ruleId: string | null;
    commitSha: string | null;
  }> {
    if (!dto.rule) {
      return {
        sourceDialect: dto.sourceDialect ?? '',
        query: dto.query ?? '',
        repositoryId: null,
        ruleId: null,
        commitSha: null,
      };
    }
    // The rule may live in any repository of the workspace the caller can read.
    await this.authorization.assertInTx(
      tx,
      userId,
      { tenantId, repositoryId: dto.rule.repositoryId },
      Permission.REPOSITORY_READ,
    );
    const rule = await tx.rule.findFirst({
      where: {
        tenantId,
        repositoryId: dto.rule.repositoryId,
        id: dto.rule.ruleId,
        deletedAt: null,
      },
      select: {
        id: true,
        queryLanguage: true,
        dialect: true,
        queryText: true,
        currentCommitSha: true,
      },
    });
    if (!rule) throw new NotFoundException('Rule not found');
    const sourceDialect =
      dto.sourceDialect ?? converterDialectFor(rule.queryLanguage, rule.dialect);
    if (!sourceDialect) {
      throw new UnprocessableEntityException({
        code: ErrorCode.UNPROCESSABLE,
        message: "The rule's query language is not supported by the converter",
      });
    }
    if (rule.queryText.length === 0 || rule.queryText.length > 65_536) {
      throw new UnprocessableEntityException({
        code: ErrorCode.UNPROCESSABLE,
        message: "The rule's query is empty or too long to convert",
      });
    }
    return {
      sourceDialect,
      query: rule.queryText,
      repositoryId: dto.rule.repositoryId,
      ruleId: rule.id,
      commitSha: rule.currentCommitSha,
    };
  }

  private findByKey(tx: DbTransaction, tenantId: string, userId: string, key: string) {
    return tx.conversion.findUnique({
      where: {
        tenantId_createdByUserId_idempotencyKey: {
          tenantId,
          createdByUserId: userId,
          idempotencyKey: key,
        },
      },
      include: { result: true },
    });
  }

  private replay(
    existing: Conversion & { result: ConversionResult | null },
    organizationId: string,
    requestHash: string,
  ) {
    if (existing.requestHash !== requestHash || existing.organizationId !== organizationId) {
      throw new ConflictException({
        code: ErrorCode.IDEMPOTENCY_KEY_REUSED,
        message: 'This idempotency key was already used for a different request',
      });
    }
    return { conversion: existing, replayed: true };
  }

  private async enqueue(conversion: Conversion, correlationId: string, userId: string) {
    try {
      await this.queue.add(
        ConversionJobName.RUN,
        createJobEnvelope({
          correlationId,
          tenantId: conversion.tenantId,
          payload: { conversionId: conversion.id },
        }),
        { jobId: conversion.id },
      );
    } catch (error) {
      this.logger.error(
        { err: error instanceof Error ? error.message : 'unknown' },
        'conversion enqueue failed',
      );
      await this.db.tenant(conversion.tenantId, userId, (tx) =>
        tx.conversion.updateMany({
          where: { id: conversion.id, status: ConversionStatus.QUEUED },
          data: {
            status: ConversionStatus.FAILED,
            errorCode: 'queue.unavailable',
            completedAt: new Date(),
          },
        }),
      );
      throw new ServiceUnavailableException({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        message: 'The conversion could not be queued; retry later',
      });
    }
  }
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function toView(row: Conversion & { result: ConversionResult | null }): ConversionView {
  const r = row.result;
  return {
    id: row.id,
    organizationId: row.organizationId,
    sourceDialect: row.sourceDialect,
    targetDialect: row.targetDialect,
    mode: MODE_FROM_DB[row.mode],
    status: row.status,
    source:
      row.ruleId && row.repositoryId
        ? {
            type: 'rule',
            repositoryId: row.repositoryId,
            ruleId: row.ruleId,
            commitSha: row.ruleCommitSha,
          }
        : { type: 'query' },
    sourceQuery: row.sourceQuery,
    fieldMappingSetId: row.fieldMappingSetId,
    options: row.options,
    errorCode: row.errorCode,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    result: r
      ? {
          status: r.status,
          method: r.method,
          query: r.targetQuery,
          warnings: r.warnings,
          unsupported: r.unsupported,
          fieldMappings: r.fieldMappings,
          semanticDifferences: r.semanticDifferences,
          validation: r.validation,
          reviewRequired: r.reviewRequired,
          error: r.error,
          logicalSource: r.logicalSource,
          ai: r.aiProvider ? { provider: r.aiProvider, model: r.aiModel } : null,
          engineVersion: r.engineVersion,
          profile: { name: r.profileName, version: r.profileVersion },
          createdAt: r.createdAt.toISOString(),
        }
      : null,
  };
}
