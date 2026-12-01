import { createHash, createHmac } from 'node:crypto';
import { z } from 'zod';

// ---------------------------------------------------------------- schemas

export const CONVERSION_MODES = ['strict', 'assisted', 'best_effort'] as const;
export type ConversionMode = (typeof CONVERSION_MODES)[number];

const spanSchema = z.object({ start: z.number().int(), end: z.number().int() }).strict();

export const diagnosticSchema = z
  .object({
    code: z.string().max(200),
    severity: z.enum(['error', 'warning', 'info']),
    message: z.string().max(2000),
    span: spanSchema.optional(),
  })
  .strict();
export type ConverterDiagnostic = z.infer<typeof diagnosticSchema>;

export const fieldMappingEntrySchema = z
  .object({
    sourceField: z.string().nullable(),
    canonicalField: z.string().nullable(),
    targetField: z.string().nullable(),
    status: z.enum(['mapped', 'lossy', 'passthrough', 'unmapped']),
  })
  .strict();

export const semanticDifferenceSchema = z
  .object({
    code: z.string().max(200),
    severity: z.enum(['info', 'lossy']),
    message: z.string().max(2000),
  })
  .strict();

export const conversionResultSchema = z
  .object({
    sourceDialect: z.string(),
    targetDialect: z.string(),
    mode: z.enum(CONVERSION_MODES),
    status: z.enum(['succeeded', 'succeeded_with_warnings', 'failed']),
    method: z.enum(['deterministic', 'ai_assisted', 'none']),
    query: z.string().max(131_072).nullable(),
    warnings: z.array(diagnosticSchema).max(500),
    unsupported: z.array(diagnosticSchema).max(500),
    fieldMappings: z.array(fieldMappingEntrySchema).max(2000),
    semanticDifferences: z.array(semanticDifferenceSchema).max(500),
    validation: z
      .object({
        targetSyntaxValid: z.boolean().nullable(),
        roundTripEquivalent: z.boolean().nullable(),
        diagnostics: z.array(diagnosticSchema).max(500),
      })
      .strict(),
    reviewRequired: z.boolean(),
    error: diagnosticSchema.nullable(),
    logicalSource: z.string().nullable(),
    ai: z.object({ provider: z.string(), model: z.string() }).strict().nullable(),
    profile: z.object({ name: z.string(), version: z.string() }).strict(),
    engineVersion: z.string(),
  })
  .strict();
export type ConverterResult = z.infer<typeof conversionResultSchema>;

export const validationOutcomeSchema = z
  .object({
    dialect: z.string(),
    valid: z.boolean(),
    diagnostics: z.array(diagnosticSchema).max(500),
  })
  .strict();
export type ValidationOutcome = z.infer<typeof validationOutcomeSchema>;

export const batchValidationSchema = z
  .object({ results: z.array(validationOutcomeSchema.extend({ id: z.string() })) })
  .strict();

export const dialectsSchema = z
  .object({
    dialects: z.array(
      z
        .object({
          id: z.string(),
          name: z.string(),
          language: z.string(),
          aliases: z.array(z.string()),
          source: z.boolean(),
          target: z.boolean(),
        })
        .strict(),
    ),
    modes: z.array(z.string()),
  })
  .strict();
export type ConverterDialects = z.infer<typeof dialectsSchema>;

export interface FieldMappingOverride {
  dialect: string;
  source: string;
  canonical: string;
  native: string;
}

export interface SourceOverride {
  dialect: string;
  source: string;
  container?: { kind: 'dataset' | 'preset' | 'table' | null; name: string | null };
  predicates?: { field: string; value: string; kind?: 'string' | 'enum' | 'number' }[];
}

export interface ConvertRequest {
  source: string;
  target: string;
  query: string;
  mode: ConversionMode;
  options?: { xqlCaseSensitive?: boolean | null };
  profile?: string;
  fieldMappings?: FieldMappingOverride[];
  sourceOverrides?: SourceOverride[];
}

export interface ValidateRequest {
  dialect: string;
  query: string;
  options?: { xqlCaseSensitive?: boolean | null };
}

// ---------------------------------------------------------------- signing

export const SIGNATURE_VERSION = 'v1';

/** HMAC-SHA256 over version, timestamp, method, path and the body hash (ADR-0014). */
export function signRequest(
  secret: string,
  timestamp: string,
  method: string,
  path: string,
  body: string,
): string {
  const bodyHash = createHash('sha256').update(body, 'utf8').digest('hex');
  const payload = [SIGNATURE_VERSION, timestamp, method.toUpperCase(), path, bodyHash].join('\n');
  return `${SIGNATURE_VERSION}=${createHmac('sha256', secret).update(payload).digest('hex')}`;
}

// ---------------------------------------------------------------- client

export class ConverterUnavailableError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'ConverterUnavailableError';
  }
}

/** The converter rejected the request (4xx) or answered with an unexpected shape. */
export class ConverterProtocolError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'ConverterProtocolError';
  }
}

export interface ConverterClientConfig {
  url: string;
  secret: string;
  timeoutMs?: number;
}

export class ConverterClient {
  private readonly base: string;
  private readonly timeoutMs: number;

  constructor(
    private readonly config: ConverterClientConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = () => Date.now(),
  ) {
    if (config.secret.length < 32)
      throw new Error('converter secret must be at least 32 characters');
    this.base = config.url.replace(/\/$/, '');
    this.timeoutMs = config.timeoutMs ?? 30_000;
  }

  dialects(requestId?: string): Promise<ConverterDialects> {
    return this.call('GET', '/api/v1/dialects', undefined, dialectsSchema, requestId);
  }

  convert(body: ConvertRequest, requestId?: string): Promise<ConverterResult> {
    return this.call('POST', '/api/v1/convert', body, conversionResultSchema, requestId);
  }

  validate(body: ValidateRequest, requestId?: string): Promise<ValidationOutcome> {
    return this.call('POST', '/api/v1/validate', body, validationOutcomeSchema, requestId);
  }

  validateBatch(
    items: (ValidateRequest & { id: string })[],
    requestId?: string,
  ): Promise<z.infer<typeof batchValidationSchema>> {
    return this.call('POST', '/api/v1/validate/batch', { items }, batchValidationSchema, requestId);
  }

  private async call<T>(
    method: 'GET' | 'POST',
    path: string,
    body: unknown,
    schema: z.ZodType<T>,
    requestId?: string,
  ): Promise<T> {
    const payload = body === undefined ? '' : JSON.stringify(body);
    const timestamp = String(Math.floor(this.now() / 1000));
    const headers: Record<string, string> = {
      accept: 'application/json',
      'x-sep-timestamp': timestamp,
      'x-sep-signature': signRequest(this.config.secret, timestamp, method, path, payload),
    };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (requestId && /^[A-Za-z0-9._:-]{1,128}$/.test(requestId))
      headers['x-request-id'] = requestId;
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.base}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : payload,
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
      });
    } catch (error) {
      throw new ConverterUnavailableError(`converter ${method} ${path} unreachable`, error);
    }
    const text = await response.text();
    if (response.status >= 500 || response.status === 429) {
      throw new ConverterUnavailableError(
        `converter ${method} ${path} returned HTTP ${response.status}`,
      );
    }
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      throw new ConverterProtocolError('converter returned invalid JSON', response.status);
    }
    if (!response.ok) {
      const code = (json as { error?: { code?: unknown } } | undefined)?.error?.code;
      throw new ConverterProtocolError(
        `converter rejected ${method} ${path} with HTTP ${response.status}`,
        response.status,
        typeof code === 'string' ? code : undefined,
      );
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new ConverterProtocolError(
        'converter response does not match the contract',
        response.status,
      );
    }
    return parsed.data;
  }
}
