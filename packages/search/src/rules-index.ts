/** Rule search index (versioned name; reindex into a new name on mapping changes). */
export const RULES_INDEX = 'sep-rules-v1';

const keyword = { type: 'keyword' } as const;

export const RULES_INDEX_DEFINITION = {
  settings: {
    number_of_shards: 1,
    number_of_replicas: 0,
    analysis: {
      normalizer: { lowercase: { type: 'custom', filter: ['lowercase'] } },
    },
  },
  mappings: {
    dynamic: 'strict',
    properties: {
      rule_id: keyword,
      tenant_id: keyword,
      repository_id: keyword,
      repository_full_name: { type: 'keyword', normalizer: 'lowercase' },
      repository_visibility: keyword,
      rule_uid: keyword,
      path: keyword,
      format: keyword,
      name: { type: 'text', fields: { raw: { type: 'keyword', normalizer: 'lowercase' } } },
      description: { type: 'text' },
      author: { type: 'text', fields: { raw: keyword } },
      severity: keyword,
      status: keyword,
      category: keyword,
      query_language: keyword,
      dialect: keyword,
      query_text: { type: 'text' },
      platforms: keyword,
      tactics: keyword,
      techniques: keyword,
      telemetry: keyword,
      data_sources: keyword,
      tags: keyword,
      validation_status: keyword,
      commit_sha: keyword,
      updated_at: { type: 'date' },
    },
  },
} as const;

export interface RuleSearchDocument {
  rule_id: string;
  tenant_id: string;
  repository_id: string;
  repository_full_name: string;
  repository_visibility: 'PRIVATE' | 'PUBLIC';
  rule_uid: string;
  path: string;
  format: string;
  name: string;
  description: string | null;
  author: string | null;
  severity: string | null;
  status: string | null;
  category: string | null;
  query_language: string;
  dialect: string | null;
  query_text: string;
  platforms: string[];
  tactics: string[];
  techniques: string[];
  telemetry: string[];
  data_sources: string[];
  tags: string[];
  validation_status: string;
  commit_sha: string | null;
  updated_at: string;
}

export interface RuleSearchFilters {
  severity?: string[];
  status?: string[];
  tactic?: string;
  technique?: string;
  language?: string;
  platform?: string;
  validationStatus?: string;
  repositoryId?: string;
}

/**
 * Who may see what. There is deliberately no "everything" scope: a query is
 * always confined to explicit repositories of one tenant, or to public
 * repositories.
 */
export type RuleSearchScope =
  { kind: 'tenant'; tenantId: string; repositoryIds: readonly string[] } | { kind: 'public' };

export class InvalidSearchScopeError extends Error {}

export function buildRuleSearchQuery(input: {
  scope: RuleSearchScope;
  text?: string;
  filters?: RuleSearchFilters;
  from: number;
  size: number;
}): Record<string, unknown> {
  const filter: unknown[] = [];
  if (input.scope.kind === 'tenant') {
    if (!input.scope.tenantId)
      throw new InvalidSearchScopeError('tenant scope requires a tenant id');
    filter.push({ term: { tenant_id: input.scope.tenantId } });
    filter.push({ terms: { repository_id: [...input.scope.repositoryIds] } });
  } else if (input.scope.kind === 'public') {
    filter.push({ term: { repository_visibility: 'PUBLIC' } });
  } else {
    throw new InvalidSearchScopeError('unknown scope');
  }
  const f = input.filters ?? {};
  if (f.severity?.length) filter.push({ terms: { severity: f.severity } });
  if (f.status?.length) filter.push({ terms: { status: f.status } });
  if (f.tactic) filter.push({ term: { tactics: f.tactic } });
  if (f.technique) {
    // T1003 also matches its sub-techniques (T1003.001 ...).
    filter.push({
      bool: {
        should: [
          { term: { techniques: f.technique } },
          { prefix: { techniques: `${f.technique}.` } },
        ],
        minimum_should_match: 1,
      },
    });
  }
  if (f.language) filter.push({ term: { query_language: f.language } });
  if (f.platform) filter.push({ term: { platforms: f.platform } });
  if (f.validationStatus) filter.push({ term: { validation_status: f.validationStatus } });
  if (f.repositoryId) filter.push({ term: { repository_id: f.repositoryId } });

  const text = input.text?.trim();
  const must = text
    ? [
        {
          simple_query_string: {
            query: text,
            fields: [
              'name^4',
              'description^2',
              'query_text',
              'author',
              'tags',
              'techniques',
              'telemetry',
              'data_sources',
            ],
            default_operator: 'and',
            flags: 'AND|OR|NOT|PHRASE|PREFIX|WHITESPACE',
          },
        },
      ]
    : [{ match_all: {} }];

  return {
    from: input.from,
    size: input.size,
    track_total_hits: true,
    query: { bool: { must, filter } },
    sort: text ? ['_score', { 'name.raw': 'asc' }] : [{ 'name.raw': 'asc' }, { rule_id: 'asc' }],
    _source: { excludes: ['query_text'] },
  };
}
