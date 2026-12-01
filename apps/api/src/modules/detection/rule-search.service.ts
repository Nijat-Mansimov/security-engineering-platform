import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  OnModuleInit,
  Logger,
} from '@nestjs/common';
import {
  OpenSearchClient,
  RULES_INDEX,
  RULES_INDEX_DEFINITION,
  SearchRequestError,
  SearchUnavailableError,
  buildRuleSearchQuery,
  type RuleSearchDocument,
  type RuleSearchScope,
} from '@sep/search';
import { ErrorCode } from '@sep/shared-types';
import { decodePageCursor, pageResult, type Page } from '../../common/pagination/pagination';
import { API_CONFIG, type ApiConfig } from '../../config/api-config';
import { AuthorizationService } from '../authorization/authorization.service';
import type { RuleSearchQueryDto, SearchHitDto } from './dto/detection.dto';

const MAX_WINDOW = 10_000;

/** Full-text rule search. Every query is scoped (tenant + readable repositories, or public). */
@Injectable()
export class RuleSearchService implements OnModuleInit {
  private readonly logger = new Logger(RuleSearchService.name);
  private readonly client: OpenSearchClient;

  constructor(
    @Inject(API_CONFIG) config: ApiConfig,
    private readonly authorization: AuthorizationService,
  ) {
    this.client = new OpenSearchClient({
      url: config.OPENSEARCH_URL,
      username: config.OPENSEARCH_USERNAME,
      password: config.OPENSEARCH_PASSWORD,
    });
  }

  onModuleInit(): void {
    // Best effort: the worker also creates the index before writing.
    void this.client
      .ensureIndex(RULES_INDEX, RULES_INDEX_DEFINITION)
      .catch((error: unknown) =>
        this.logger.warn(
          { reason: (error as Error).message },
          'Search index not ensured at startup',
        ),
      );
  }

  async searchTenant(
    userId: string,
    tenantId: string,
    query: RuleSearchQueryDto,
  ): Promise<Page<SearchHitDto>> {
    const repositoryIds = await this.authorization.readableRepositoryIds(userId, tenantId);
    return this.run({ kind: 'tenant', tenantId, repositoryIds }, query);
  }

  searchPublic(query: RuleSearchQueryDto): Promise<Page<SearchHitDto>> {
    return this.run({ kind: 'public' }, query);
  }

  private async run(
    scope: RuleSearchScope,
    query: RuleSearchQueryDto,
  ): Promise<Page<SearchHitDto>> {
    const page = decodePageCursor(query.cursor);
    const from = (page - 1) * query.limit;
    if (from + query.limit > MAX_WINDOW) {
      throw new HttpException(
        { code: ErrorCode.BAD_REQUEST, message: 'Result window too large; refine the query' },
        HttpStatus.BAD_REQUEST,
      );
    }
    try {
      const result = await this.client.search<RuleSearchDocument>(
        RULES_INDEX,
        buildRuleSearchQuery({
          scope,
          text: query.q,
          filters: {
            severity: query.severity,
            status: query.status,
            tactic: query.tactic,
            technique: query.technique,
            language: query.language,
            platform: query.platform,
            validationStatus: query.validationStatus,
            repositoryId: query.repositoryId,
          },
          from,
          size: query.limit,
        }),
      );
      const items = result.hits.map(({ source: d }) => ({
        id: d.rule_id,
        ruleUid: d.rule_uid,
        name: d.name,
        severity: d.severity,
        status: d.status,
        queryLanguage: d.query_language,
        path: d.path,
        tactics: d.tactics,
        techniques: d.techniques,
        validationStatus: d.validation_status,
        repository: {
          id: d.repository_id,
          tenantId: d.tenant_id,
          fullName: d.repository_full_name,
          visibility: d.repository_visibility,
        },
      }));
      return pageResult(items, page, query.limit, result.total);
    } catch (error) {
      if (error instanceof SearchRequestError && error.reason === 'index_not_found_exception') {
        return { items: [], nextCursor: null };
      }
      if (error instanceof SearchUnavailableError || error instanceof SearchRequestError) {
        this.logger.error({ reason: error.message }, 'Search failed');
        throw new HttpException(
          { code: ErrorCode.SERVICE_UNAVAILABLE, message: 'Search is unavailable' },
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      throw error;
    }
  }
}
