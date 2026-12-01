import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  ConverterClient,
  ConverterProtocolError,
  ConverterUnavailableError,
  type ConverterResult,
  type FieldMappingOverride,
  type SourceOverride,
} from '@sep/api-contracts';
import { ConversionStatus, isUniqueViolation, withDbContext, type Prisma } from '@sep/database';
import { PrismaService } from '../../infrastructure/infrastructure.module';
import { WebhookEventType } from '@sep/shared-types';
import { WebhookEmitter } from '../integrations/integration-runtime';
import { CONVERTER_CLIENT } from './converter-client';

const FINAL: ConversionStatus[] = [
  ConversionStatus.SUCCEEDED,
  ConversionStatus.SUCCEEDED_WITH_WARNINGS,
  ConversionStatus.FAILED,
];
const STATUS_FROM_RESULT = {
  succeeded: ConversionStatus.SUCCEEDED,
  succeeded_with_warnings: ConversionStatus.SUCCEEDED_WITH_WARNINGS,
  failed: ConversionStatus.FAILED,
} as const;
const MODE = { STRICT: 'strict', ASSISTED: 'assisted', BEST_EFFORT: 'best_effort' } as const;

export type RunOutcome =
  { outcome: 'skipped'; reason: string } | { outcome: 'completed'; status: ConversionStatus };

/** Thrown when the converter is unreachable and BullMQ should retry the job. */
export class RetryableConversionError extends Error {}

/**
 * Executes one stored conversion through the converter service and writes
 * the immutable result. Idempotent: finished conversions are skipped and the
 * result row is unique per conversion.
 */
@Injectable()
export class ConversionRunner {
  private readonly logger = new Logger(ConversionRunner.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONVERTER_CLIENT) private readonly converter: ConverterClient,
    @Optional() private readonly webhooks?: WebhookEmitter,
  ) {}

  async run(
    tenantId: string,
    conversionId: string,
    correlationId: string,
    lastAttempt: boolean,
  ): Promise<RunOutcome> {
    const conversion = await withDbContext(this.prisma, { tenantId }, (tx) =>
      tx.conversion.findFirst({ where: { tenantId, id: conversionId } }),
    );
    if (!conversion) return { outcome: 'skipped', reason: 'not_found' };
    if (FINAL.includes(conversion.status)) return { outcome: 'skipped', reason: 'already_final' };

    await withDbContext(this.prisma, { tenantId }, (tx) =>
      tx.conversion.updateMany({
        where: {
          tenantId,
          id: conversionId,
          status: { in: [ConversionStatus.QUEUED, ConversionStatus.RUNNING] },
        },
        data: {
          status: ConversionStatus.RUNNING,
          startedAt: new Date(),
          attempts: { increment: 1 },
        },
      }),
    );

    let overrides: { fieldMappings: FieldMappingOverride[]; sourceOverrides: SourceOverride[] } = {
      fieldMappings: [],
      sourceOverrides: [],
    };
    if (conversion.fieldMappingSetId) {
      const set = await withDbContext(this.prisma, { tenantId }, (tx) =>
        tx.fieldMappingSet.findFirst({
          where: {
            tenantId,
            organizationId: conversion.organizationId,
            id: conversion.fieldMappingSetId ?? '',
          },
        }),
      );
      if (!set) return this.fail(tenantId, conversionId, 'field_mapping_set.missing');
      overrides = {
        fieldMappings: set.fields as unknown as FieldMappingOverride[],
        sourceOverrides: set.sources as unknown as SourceOverride[],
      };
    }

    const options = (conversion.options ?? {}) as { xqlCaseSensitive?: boolean | null };
    let result: ConverterResult;
    try {
      result = await this.converter.convert(
        {
          source: conversion.sourceDialect,
          target: conversion.targetDialect,
          query: conversion.sourceQuery,
          mode: MODE[conversion.mode],
          options: { xqlCaseSensitive: options.xqlCaseSensitive ?? null },
          ...overrides,
        },
        correlationId,
      );
    } catch (error) {
      if (error instanceof ConverterUnavailableError) {
        if (lastAttempt) return this.fail(tenantId, conversionId, 'converter.unavailable');
        throw new RetryableConversionError('converter unavailable');
      }
      if (error instanceof ConverterProtocolError) {
        this.logger.warn(
          { status: error.status, code: error.code },
          'converter rejected conversion',
        );
        return this.fail(tenantId, conversionId, 'converter.rejected');
      }
      throw error;
    }
    const outcome = await this.complete(tenantId, conversionId, result);
    await this.announce(tenantId, conversion.organizationId, conversionId, outcome, correlationId);
    return outcome;
  }

  private async announce(
    tenantId: string,
    organizationId: string,
    conversionId: string,
    outcome: RunOutcome,
    correlationId: string,
  ): Promise<void> {
    if (!this.webhooks || outcome.outcome !== 'completed') return;
    await this.webhooks.emit({
      tenantId,
      organizationId,
      type: WebhookEventType.CONVERSION_COMPLETED,
      correlationId,
      data: { conversionId, status: outcome.status },
    });
  }

  private async complete(
    tenantId: string,
    conversionId: string,
    r: ConverterResult,
  ): Promise<RunOutcome> {
    const status = STATUS_FROM_RESULT[r.status];
    const json = (v: unknown) => v as Prisma.InputJsonValue;
    await withDbContext(this.prisma, { tenantId }, async (tx) => {
      try {
        await tx.conversionResult.create({
          data: {
            tenantId,
            conversionId,
            status,
            method: r.method,
            targetQuery: status === ConversionStatus.FAILED ? null : r.query,
            warnings: json(r.warnings),
            unsupported: json(r.unsupported),
            fieldMappings: json(r.fieldMappings),
            semanticDifferences: json(r.semanticDifferences),
            validation: json(r.validation),
            // AI output always needs review, whatever the converter says.
            reviewRequired: r.reviewRequired || r.method === 'ai_assisted',
            error: r.error ? json(r.error) : undefined,
            logicalSource: r.logicalSource,
            aiProvider: r.ai?.provider ?? null,
            aiModel: r.ai?.model ?? null,
            engineVersion: r.engineVersion.slice(0, 32),
            profileName: r.profile.name.slice(0, 64),
            profileVersion: r.profile.version.slice(0, 32),
          },
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error; // result already stored by an earlier attempt
      }
      await tx.conversion.updateMany({
        where: { tenantId, id: conversionId },
        data: { status, errorCode: r.error?.code.slice(0, 100) ?? null, completedAt: new Date() },
      });
    });
    return { outcome: 'completed', status };
  }

  private async fail(tenantId: string, conversionId: string, code: string): Promise<RunOutcome> {
    await withDbContext(this.prisma, { tenantId }, (tx) =>
      tx.conversion.updateMany({
        where: { tenantId, id: conversionId },
        data: { status: ConversionStatus.FAILED, errorCode: code, completedAt: new Date() },
      }),
    );
    return { outcome: 'completed', status: ConversionStatus.FAILED };
  }
}
