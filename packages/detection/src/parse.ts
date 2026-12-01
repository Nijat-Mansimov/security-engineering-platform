import { parseAllDocuments } from 'yaml';
import type { AttackCatalog } from './catalog';
import {
  statusOf,
  type NormalizedRule,
  type ValidationIssue,
  type ValidationStatus,
} from './model';
import { SEP_DETECTION_SCHEMA_ID, sepDetectionV1Schema } from './schema';
import { looksLikeSigma, normalizeSigma } from './sigma';

export const MAX_RULE_FILE_BYTES = 256 * 1024;
const RULE_FILE_PATTERN = /\.(ya?ml)$/i;
const IGNORED_PREFIXES = ['.github/', '.gitea/', '.forgejo/', '.gitlab/'];

/** Candidate files for rule indexing (by path and size only). */
export function isRuleFileCandidate(path: string, size: number): boolean {
  if (!RULE_FILE_PATTERN.test(path) || size > MAX_RULE_FILE_BYTES) return false;
  return (
    !IGNORED_PREFIXES.some((p) => path.startsWith(p)) &&
    !path.split('/').some((s) => s.startsWith('.'))
  );
}

export type ParseResult =
  | { kind: 'not-a-rule' }
  | { kind: 'invalid'; issues: ValidationIssue[] }
  | {
      kind: 'rule';
      rule: NormalizedRule;
      issues: ValidationIssue[];
      validationStatus: ValidationStatus;
    };

/**
 * Parses one file. YAML is parsed in strict, safe mode: no custom tags, unique
 * keys, alias expansion capped (billion-laughs), single document, size limit.
 * Files that are neither `sep.detection/v1` nor Sigma are ignored.
 */
export function parseRuleFile(content: string, catalog: AttackCatalog): ParseResult {
  if (Buffer.byteLength(content, 'utf8') > MAX_RULE_FILE_BYTES) {
    return {
      kind: 'invalid',
      issues: [{ severity: 'error', code: 'file.too_large', message: 'Rule file exceeds 256 KiB' }],
    };
  }
  const documents = parseAllDocuments(content, {
    strict: true,
    uniqueKeys: true,
    customTags: [],
    version: '1.2',
  });
  if (!Array.isArray(documents) || documents.length === 0) return { kind: 'not-a-rule' };
  if (documents.length > 1) {
    return {
      kind: 'invalid',
      issues: [
        {
          severity: 'error',
          code: 'yaml.multi_document',
          message: 'Multi-document YAML rule files are not supported',
        },
      ],
    };
  }
  const document = documents[0]!;
  // Unknown tags (e.g. !!js/function) are never resolved; treat them as errors.
  if (document.warnings.length > 0) {
    return {
      kind: 'invalid',
      issues: [
        { severity: 'error', code: 'yaml.unsupported_tag', message: 'Unsupported YAML tag' },
      ],
    };
  }
  if (document.errors.length > 0) {
    return {
      kind: 'invalid',
      issues: document.errors.slice(0, 5).map((e) => ({
        severity: 'error' as const,
        code: 'yaml.syntax',
        message: e.message.split('\n')[0] ?? 'Invalid YAML',
      })),
    };
  }
  let doc: unknown;
  try {
    doc = document.toJS({ maxAliasCount: 50 });
  } catch (error) {
    return {
      kind: 'invalid',
      issues: [
        { severity: 'error', code: 'yaml.syntax', message: (error as Error).message.slice(0, 200) },
      ],
    };
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return { kind: 'not-a-rule' };
  const record = doc as Record<string, unknown>;

  let rule: NormalizedRule | null;
  const issues: ValidationIssue[] = [];
  if (record.schema === SEP_DETECTION_SCHEMA_ID) {
    const parsed = sepDetectionV1Schema.safeParse(record);
    if (!parsed.success) {
      return {
        kind: 'invalid',
        issues: parsed.error.issues.slice(0, 20).map((i) => ({
          severity: 'error',
          code: 'schema',
          message: i.message,
          field: i.path.join('.') || undefined,
        })),
      };
    }
    const d = parsed.data;
    rule = {
      uid: d.id,
      format: 'sep.detection/v1',
      name: d.name,
      description: d.description ?? null,
      author: d.author ?? null,
      severity: d.severity,
      category: d.category ?? null,
      status: d.status,
      query: { language: d.query.language, dialect: d.query.dialect ?? null, text: d.query.text },
      platforms: d.platforms,
      tactics: d.mitre.tactics,
      techniques: d.mitre.techniques,
      telemetry: d.telemetry,
      dataSources: d.data_sources,
      falsePositives: d.false_positives,
      references: d.references,
      tags: d.tags,
    };
  } else if (typeof record.schema === 'string' && record.schema.startsWith('sep.detection/')) {
    return {
      kind: 'invalid',
      issues: [
        {
          severity: 'error',
          code: 'schema.version',
          message: `Unsupported schema "${record.schema}"`,
          field: 'schema',
        },
      ],
    };
  } else if (looksLikeSigma(record)) {
    const sigma = normalizeSigma(record, content);
    if (!sigma.rule) return { kind: 'invalid', issues: sigma.issues };
    rule = sigma.rule;
    issues.push(...sigma.issues);
  } else {
    return { kind: 'not-a-rule' };
  }

  issues.push(...validateRule(rule, catalog));
  return { kind: 'rule', rule, issues, validationStatus: statusOf(issues) };
}

/**
 * Semantic validation against the ATT&CK catalogue and platform rules.
 * Tactic short names are resolved to ids in place. Query *syntax* validation
 * is performed by the converter's parsers (Phase 4).
 */
export function validateRule(rule: NormalizedRule, catalog: AttackCatalog): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const tacticIds: string[] = [];
  for (const tactic of rule.tactics) {
    const id = catalog.tactics.has(tactic) ? tactic : catalog.tacticIdByShortName.get(tactic);
    if (id) tacticIds.push(id);
    else
      issues.push({
        severity: 'warning',
        code: 'mitre.unknown_tactic',
        message: `Unknown ATT&CK tactic "${tactic}"`,
        field: 'mitre.tactics',
      });
  }
  rule.tactics = [...new Set(tacticIds)];

  const techniqueTactics = new Set<string>();
  const techniques: string[] = [];
  for (const technique of rule.techniques) {
    const entry = catalog.techniques.get(technique);
    if (!entry) {
      issues.push({
        severity: 'warning',
        code: 'mitre.unknown_technique',
        message: `Unknown, revoked or deprecated ATT&CK technique "${technique}" (catalogue ${catalog.version})`,
        field: 'mitre.techniques',
      });
      continue;
    }
    techniques.push(technique);
    for (const shortName of entry.tactics) {
      const id = catalog.tacticIdByShortName.get(shortName);
      if (id) techniqueTactics.add(id);
    }
  }
  rule.techniques = [...new Set(techniques)];
  // Derive tactics from techniques when none were declared.
  if (rule.tactics.length === 0) rule.tactics = [...techniqueTactics].sort();
  else {
    for (const tactic of rule.tactics) {
      if (techniqueTactics.size > 0 && !techniqueTactics.has(tactic)) {
        issues.push({
          severity: 'warning',
          code: 'mitre.tactic_mismatch',
          message: `Tactic ${tactic} is not implied by any declared technique`,
          field: 'mitre.tactics',
        });
      }
    }
  }

  if (rule.techniques.length === 0) {
    issues.push({
      severity: 'warning',
      code: 'mitre.unmapped',
      message: 'Rule is not mapped to any ATT&CK technique',
      field: 'mitre.techniques',
    });
  }
  if (!rule.severity)
    issues.push({
      severity: 'warning',
      code: 'severity.missing',
      message: 'Severity is missing',
      field: 'severity',
    });
  if (rule.query.language !== 'sigma' && !rule.query.dialect) {
    issues.push({
      severity: 'warning',
      code: 'query.dialect_missing',
      message: 'Declare query.dialect (platform:language[@version])',
      field: 'query.dialect',
    });
  }
  if (!rule.query.text.trim())
    issues.push({
      severity: 'error',
      code: 'query.empty',
      message: 'Query is empty',
      field: 'query.text',
    });
  for (const reference of rule.references) {
    if (!/^https?:\/\//i.test(reference)) {
      issues.push({
        severity: 'warning',
        code: 'reference.scheme',
        message: 'References must be http(s) URLs',
        field: 'references',
      });
      break;
    }
  }
  return issues;
}
