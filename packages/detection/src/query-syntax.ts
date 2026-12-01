import { statusOf, type ValidationIssue, type ValidationStatus } from './model';

/** Structural subset of the converter's validation outcome (no client dependency). */
export interface QueryValidationOutcome {
  valid: boolean;
  diagnostics: {
    code: string;
    severity: 'error' | 'warning' | 'info';
    message: string;
    span?: { start: number; end: number };
  }[];
}

export const QUERY_SYNTAX_UNCHECKED: ValidationIssue = {
  severity: 'warning',
  code: 'query.syntax_unchecked',
  message: 'The query syntax could not be checked (converter unavailable)',
  field: 'query.text',
};

/**
 * Turns the converter's verdict on a rule query into rule validation issues.
 *
 * - Syntax, limit and semantic errors make the rule INVALID (`query.syntax_invalid`).
 * - Constructs outside the converter's supported subset are *not* errors of
 *   the rule: they are reported as a warning (`query.unsupported_construct`).
 * - An unknown dialect means the query was not checked (`query.syntax_unchecked`).
 */
export function querySyntaxIssues(outcome: QueryValidationOutcome): ValidationIssue[] {
  if (outcome.valid) return [];
  const first = outcome.diagnostics.find((d) => d.severity === 'error');
  if (!first) return [];
  const at = first.span ? ` (characters ${first.span.start}-${first.span.end})` : '';
  if (first.code.startsWith('dialect.')) {
    return [
      { ...QUERY_SYNTAX_UNCHECKED, message: 'The query dialect is not supported by the converter' },
    ];
  }
  if (first.code.startsWith('unsupported.')) {
    return [
      {
        severity: 'warning',
        code: 'query.unsupported_construct',
        message: `The query uses a construct the converter does not support yet: ${first.message}${at}`,
        field: 'query.text',
      },
    ];
  }
  return [
    {
      severity: 'error',
      code: 'query.syntax_invalid',
      message: `${first.message}${at}`,
      field: 'query.text',
    },
  ];
}

export function mergeIssues(
  issues: ValidationIssue[],
  extra: ValidationIssue[],
): { issues: ValidationIssue[]; status: ValidationStatus } {
  const merged = [...issues, ...extra];
  return { issues: merged, status: statusOf(merged) };
}
