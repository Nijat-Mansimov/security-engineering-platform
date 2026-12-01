import { z } from 'zod';
import { QUERY_LANGUAGES, RULE_SEVERITIES, RULE_STATUSES } from './model';

export const SEP_DETECTION_SCHEMA_ID = 'sep.detection/v1';

const shortText = (max: number) => z.string().trim().min(1).max(max);
const list = (item: z.ZodType<string>, max = 100) => z.array(item).max(max).default([]);

/** Dialect identifier: platform:language[@version] (same rule as the converter's DialectId). */
export const DIALECT_PATTERN =
  /^[a-z0-9][a-z0-9_-]{0,63}:[a-z0-9][a-z0-9_-]{0,63}(?:@[A-Za-z0-9][A-Za-z0-9._-]{0,31})?$/;
export const TACTIC_ID_PATTERN = /^TA\d{4}$/;
export const TECHNIQUE_ID_PATTERN = /^T\d{4}(?:\.\d{3})?$/;

/**
 * Universal detection metadata schema, version 1 (docs/detection/README.md).
 * The query itself stays in its native dialect.
 */
export const sepDetectionV1Schema = z
  .object({
    schema: z.literal(SEP_DETECTION_SCHEMA_ID),
    id: z
      .string()
      .regex(
        /^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$/,
        'id must be 3-64 characters [A-Za-z0-9._:-] (a UUID is recommended)',
      ),
    name: shortText(255),
    description: z.string().max(10_000).optional(),
    author: shortText(255).optional(),
    severity: z.enum(RULE_SEVERITIES),
    category: shortText(100).optional(),
    status: z.enum(RULE_STATUSES).default('experimental'),
    query: z
      .object({
        language: z.enum(QUERY_LANGUAGES),
        dialect: z
          .string()
          .regex(DIALECT_PATTERN, 'dialect must look like platform:language[@version]')
          .optional(),
        text: z.string().min(1).max(100_000),
      })
      .strict(),
    platforms: list(shortText(64), 20),
    mitre: z
      .object({
        tactics: list(z.string().regex(TACTIC_ID_PATTERN, 'tactic ids look like TA0006'), 20),
        techniques: list(
          z.string().regex(TECHNIQUE_ID_PATTERN, 'technique ids look like T1003 or T1003.001'),
          50,
        ),
      })
      .strict()
      .default({ tactics: [], techniques: [] }),
    telemetry: list(shortText(100), 50),
    data_sources: list(shortText(200), 50),
    false_positives: list(z.string().trim().min(1).max(1000), 50),
    references: list(z.string().url().max(2000), 50),
    tags: list(shortText(64), 50),
  })
  .strict();

export type SepDetectionV1 = z.infer<typeof sepDetectionV1Schema>;

/** JSON Schema for editors/CI (published in docs/detection). */
export function sepDetectionJsonSchema(): unknown {
  return z.toJSONSchema(sepDetectionV1Schema, { io: 'input' });
}
