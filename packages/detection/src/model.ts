/** Normalised, format-independent view of a detection rule. */
export const RULE_SEVERITIES = ['informational', 'low', 'medium', 'high', 'critical'] as const;
export type RuleSeverity = (typeof RULE_SEVERITIES)[number];

export const RULE_STATUSES = ['experimental', 'test', 'stable', 'deprecated'] as const;
export type RuleStatus = (typeof RULE_STATUSES)[number];

export const RULE_FORMATS = ['sep.detection/v1', 'sigma'] as const;
export type RuleFormat = (typeof RULE_FORMATS)[number];

/**
 * Query languages known to the platform (P0–P2 of the converter roadmap).
 * Queries are stored in their native dialect — never translated on import.
 */
export const QUERY_LANGUAGES = [
  'xql',
  'spl',
  'kql',
  'aql',
  'sigma',
  'eql',
  'esql',
  'yara-l',
  'lucene',
  'sql',
] as const;
export type QueryLanguage = (typeof QUERY_LANGUAGES)[number];

export interface NormalizedRule {
  uid: string;
  format: RuleFormat;
  name: string;
  description: string | null;
  author: string | null;
  severity: RuleSeverity | null;
  category: string | null;
  status: RuleStatus | null;
  query: { language: QueryLanguage; dialect: string | null; text: string };
  platforms: string[];
  /** Tactic ids (TA0006) or ATT&CK short names before resolution. */
  tactics: string[];
  techniques: string[];
  telemetry: string[];
  dataSources: string[];
  falsePositives: string[];
  references: string[];
  tags: string[];
}

export type IssueSeverity = 'error' | 'warning';

export interface ValidationIssue {
  severity: IssueSeverity;
  code: string;
  message: string;
  /** Dotted path in the document, when applicable. */
  field?: string;
}

export type ValidationStatus = 'VALID' | 'WARNING' | 'INVALID';

export function statusOf(issues: readonly ValidationIssue[]): ValidationStatus {
  if (issues.some((i) => i.severity === 'error')) return 'INVALID';
  if (issues.length > 0) return 'WARNING';
  return 'VALID';
}
