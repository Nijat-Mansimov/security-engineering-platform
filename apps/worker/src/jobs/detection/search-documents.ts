import type { Repository, Rule } from '@sep/database';
import type { RuleSearchDocument } from '@sep/search';

export function toSearchDocument(
  rule: Rule & { metadata: { kind: string; value: string }[] },
  repository: Pick<Repository, 'id' | 'tenantId' | 'ownerSlug' | 'name' | 'visibility'>,
): RuleSearchDocument {
  const facet = (kind: string) => rule.metadata.filter((m) => m.kind === kind).map((m) => m.value);
  return {
    rule_id: rule.id,
    tenant_id: repository.tenantId,
    repository_id: repository.id,
    repository_full_name: `${repository.ownerSlug}/${repository.name}`,
    repository_visibility: repository.visibility,
    rule_uid: rule.ruleUid,
    path: rule.path,
    format: rule.format,
    name: rule.name,
    description: rule.description,
    author: rule.author,
    severity: rule.severity,
    status: rule.status,
    category: rule.category,
    query_language: rule.queryLanguage,
    dialect: rule.dialect,
    query_text: rule.queryText,
    platforms: facet('PLATFORM'),
    tactics: facet('TACTIC'),
    techniques: facet('TECHNIQUE'),
    telemetry: facet('TELEMETRY'),
    data_sources: facet('DATA_SOURCE'),
    tags: facet('TAG'),
    validation_status: rule.validationStatus,
    commit_sha: rule.currentCommitSha,
    updated_at: rule.updatedAt.toISOString(),
  };
}
