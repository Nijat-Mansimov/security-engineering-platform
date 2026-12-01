import {
  ConverterProtocolError,
  ConverterUnavailableError,
  type ConverterClient,
} from '@sep/api-contracts';
import type { PrismaService } from '../../infrastructure/infrastructure.module';
import { ConversionRunner, RetryableConversionError } from './conversion-runner';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ID = '44444444-4444-4444-8444-444444444444';

function setup(conversion: Record<string, unknown> | null, convert: jest.Mock) {
  const updates: Record<string, unknown>[] = [];
  const results: Record<string, unknown>[] = [];
  const tx = {
    $queryRaw: jest.fn(async () => []),
    conversion: {
      findFirst: jest.fn(async () => conversion),
      updateMany: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        updates.push(data);
        return { count: 1 };
      }),
    },
    conversionResult: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        results.push(data);
        return data;
      }),
    },
    fieldMappingSet: { findFirst: jest.fn(async () => null) },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  } as unknown as PrismaService;
  const converter = { convert } as unknown as ConverterClient;
  return { runner: new ConversionRunner(prisma, converter), updates, results, tx };
}

const QUEUED = {
  id: ID,
  tenantId: TENANT,
  organizationId: TENANT,
  status: 'QUEUED',
  mode: 'BEST_EFFORT',
  sourceDialect: 'microsoft-sentinel:kql',
  targetDialect: 'splunk:spl',
  sourceQuery: 'DeviceProcessEvents | take 1',
  options: { xqlCaseSensitive: null },
  fieldMappingSetId: null,
};

const RESULT = {
  sourceDialect: 'microsoft-sentinel:kql',
  targetDialect: 'splunk:spl',
  mode: 'best_effort',
  status: 'succeeded_with_warnings',
  method: 'ai_assisted',
  query: 'x=1',
  warnings: [],
  unsupported: [],
  fieldMappings: [],
  semanticDifferences: [],
  validation: { targetSyntaxValid: true, roundTripEquivalent: null, diagnostics: [] },
  reviewRequired: false,
  error: null,
  logicalSource: null,
  ai: { provider: 'anthropic', model: 'claude-opus-5-5' },
  profile: { name: 'default', version: '1' },
  engineVersion: '0.2.0',
};

describe('ConversionRunner', () => {
  it('stores the result and forces review for AI output', async () => {
    const convert = jest.fn(async () => RESULT);
    const { runner, results, updates } = setup(QUEUED, convert);
    const out = await runner.run(TENANT, ID, 'corr', false);
    expect(out).toEqual({ outcome: 'completed', status: 'SUCCEEDED_WITH_WARNINGS' });
    expect(convert).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'best_effort', query: QUEUED.sourceQuery }),
      'corr',
    );
    expect(results[0]).toMatchObject({
      reviewRequired: true,
      aiProvider: 'anthropic',
      targetQuery: 'x=1',
    });
    expect(updates.at(-1)).toMatchObject({ status: 'SUCCEEDED_WITH_WARNINGS' });
  });

  it('skips conversions that are already final or gone', async () => {
    const convert = jest.fn();
    expect(
      await setup({ ...QUEUED, status: 'SUCCEEDED' }, convert).runner.run(TENANT, ID, 'c', false),
    ).toEqual({
      outcome: 'skipped',
      reason: 'already_final',
    });
    expect(await setup(null, convert).runner.run(TENANT, ID, 'c', false)).toEqual({
      outcome: 'skipped',
      reason: 'not_found',
    });
    expect(convert).not.toHaveBeenCalled();
  });

  it('retries while the converter is down and fails on the last attempt', async () => {
    const convert = jest.fn(async () => {
      throw new ConverterUnavailableError('down');
    });
    await expect(setup(QUEUED, convert).runner.run(TENANT, ID, 'c', false)).rejects.toBeInstanceOf(
      RetryableConversionError,
    );
    const last = setup(QUEUED, convert);
    expect(await last.runner.run(TENANT, ID, 'c', true)).toEqual({
      outcome: 'completed',
      status: 'FAILED',
    });
    expect(last.updates.at(-1)).toMatchObject({
      status: 'FAILED',
      errorCode: 'converter.unavailable',
    });
  });

  it('fails without retry when the converter rejects the request', async () => {
    const convert = jest.fn(async () => {
      throw new ConverterProtocolError('bad', 400, 'VALIDATION_FAILED');
    });
    const ctx = setup(QUEUED, convert);
    expect(await ctx.runner.run(TENANT, ID, 'c', false)).toEqual({
      outcome: 'completed',
      status: 'FAILED',
    });
    expect(ctx.updates.at(-1)).toMatchObject({ errorCode: 'converter.rejected' });
  });

  it('fails when the referenced field mapping set was deleted', async () => {
    const convert = jest.fn();
    const ctx = setup({ ...QUEUED, fieldMappingSetId: ID }, convert);
    expect(await ctx.runner.run(TENANT, ID, 'c', false)).toEqual({
      outcome: 'completed',
      status: 'FAILED',
    });
    expect(ctx.updates.at(-1)).toMatchObject({ errorCode: 'field_mapping_set.missing' });
    expect(convert).not.toHaveBeenCalled();
  });
});
