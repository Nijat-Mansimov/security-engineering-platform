import { z } from 'zod';
import type { NormalizedRule, RuleSeverity, RuleStatus, ValidationIssue } from './model';

/** Structural subset of the Sigma specification needed for indexing. */
const sigmaSchema = z
  .object({
    title: z.string().trim().min(1).max(256),
    id: z.string().trim().min(1).max(64).optional(),
    status: z.string().optional(),
    description: z.string().max(10_000).optional(),
    author: z.string().max(255).optional(),
    level: z.string().optional(),
    tags: z.array(z.string().max(100)).max(100).optional(),
    references: z.array(z.string().max(2000)).max(100).optional(),
    falsepositives: z
      .array(z.union([z.string(), z.number()]).transform(String))
      .max(100)
      .optional(),
    logsource: z
      .object({
        product: z.string().max(100).optional(),
        category: z.string().max(100).optional(),
        service: z.string().max(100).optional(),
      })
      .passthrough(),
    detection: z
      .record(z.string(), z.unknown())
      .refine((d) => typeof d.condition === 'string' || Array.isArray(d.condition), {
        message: 'detection.condition is required',
      }),
  })
  .passthrough();

export function looksLikeSigma(doc: Record<string, unknown>): boolean {
  return 'title' in doc && 'logsource' in doc && 'detection' in doc;
}

const SIGMA_LEVELS: Record<string, RuleSeverity> = {
  informational: 'informational',
  low: 'low',
  medium: 'medium',
  high: 'high',
  critical: 'critical',
};

const SIGMA_STATUS: Record<string, RuleStatus> = {
  experimental: 'experimental',
  test: 'test',
  stable: 'stable',
  deprecated: 'deprecated',
  unsupported: 'deprecated',
};

/** Maps a Sigma rule to the normalised model. The whole document is the query. */
export function normalizeSigma(
  doc: Record<string, unknown>,
  source: string,
): { rule: NormalizedRule | null; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = [];
  const parsed = sigmaSchema.safeParse(doc);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      issues.push({
        severity: 'error',
        code: 'sigma.schema',
        message: issue.message,
        field: issue.path.join('.') || undefined,
      });
    }
    return { rule: null, issues };
  }
  const s = parsed.data;
  if (!s.id) {
    issues.push({
      severity: 'error',
      code: 'sigma.id_missing',
      message: 'Sigma rules need an id to be tracked',
      field: 'id',
    });
    return { rule: null, issues };
  }
  const level = s.level ? SIGMA_LEVELS[s.level.toLowerCase()] : undefined;
  if (s.level && !level)
    issues.push({
      severity: 'warning',
      code: 'sigma.level',
      message: `Unknown level "${s.level}"`,
      field: 'level',
    });
  const status = s.status ? SIGMA_STATUS[s.status.toLowerCase()] : undefined;

  const tactics: string[] = [];
  const techniques: string[] = [];
  const tags: string[] = [];
  for (const tag of s.tags ?? []) {
    const lower = tag.toLowerCase();
    const technique = /^attack\.(t\d{4}(?:\.\d{3})?)$/.exec(lower);
    if (technique?.[1]) techniques.push(technique[1].toUpperCase());
    else if (/^attack\.ta\d{4}$/.test(lower)) tactics.push(lower.slice(7).toUpperCase());
    else if (/^attack\.[a-z_-]+$/.test(lower) && !/^attack\.(g|s)\d{4}$/.test(lower)) {
      tactics.push(lower.slice(7).replace(/_/g, '-')); // ATT&CK short name, resolved later
    } else tags.push(tag);
  }

  return {
    issues,
    rule: {
      uid: s.id,
      format: 'sigma',
      name: s.title,
      description: s.description ?? null,
      author: s.author ?? null,
      severity: level ?? null,
      category: s.logsource.category ?? null,
      status: status ?? null,
      query: { language: 'sigma', dialect: 'sigma:sigma', text: source },
      platforms: [],
      tactics,
      techniques,
      telemetry: s.logsource.category ? [s.logsource.category] : [],
      dataSources: [s.logsource.product, s.logsource.service].filter((v): v is string => !!v),
      falsePositives: s.falsepositives ?? [],
      references: s.references ?? [],
      tags,
    },
  };
}
