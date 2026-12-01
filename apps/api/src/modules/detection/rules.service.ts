import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ConverterClient } from '@sep/api-contracts';
import {
  QUERY_SYNTAX_UNCHECKED,
  mergeIssues,
  parseRuleFile,
  querySyntaxIssues,
  scanRuleFiles,
  type NormalizedRule,
  type ValidationIssue,
} from '@sep/detection';
import { converterDialectFor } from '@sep/shared-types';
import { CONVERTER_CLIENT } from '../../infrastructure/converter/converter.module';
import { Prisma, RuleMetadataKind, type Rule, type RuleMetadata } from '@sep/database';
import { forgejoRuleFileSource } from '@sep/forgejo';
import { DetectionJobName } from '@sep/shared-types';
import type {
  AuthenticatedPrincipal,
  AuthorizationContext,
  RequestMeta,
} from '../../common/auth/principal';
import { afterCursor, decodeCursor, toPage, type Page } from '../../common/pagination/pagination';
import { API_CONFIG, type ApiConfig } from '../../config/api-config';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { type AuditAction, AuditService } from '../audit/audit.service';
import { forgejoCall } from '../git/forgejo-errors';
import { GitInfrastructureService } from '../git/git-infrastructure.service';
import { RepositoriesService } from '../git/repositories.service';
import { AttackCatalogService } from './attack-catalog.service';
import { DetectionEventsService } from './detection-events.service';
import type {
  IndexStatusDto,
  RuleDetailDto,
  RuleFilterQueryDto,
  RuleSummaryDto,
  RuleVersionDto,
  ValidateRefQueryDto,
} from './dto/detection.dto';

type RuleWithMetadata = Rule & { metadata: RuleMetadata[] };
const facet = (rule: RuleWithMetadata, kind: RuleMetadataKind) =>
  rule.metadata.filter((m) => m.kind === kind).map((m) => m.value);

/** Read side of the rule index plus validation (Git remains the source of truth). */
@Injectable()
export class RulesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly git: GitInfrastructureService,
    private readonly catalog: AttackCatalogService,
    private readonly events: DetectionEventsService,
    private readonly audit: AuditService,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    @Inject(CONVERTER_CLIENT) private readonly converter: ConverterClient,
  ) {}

  private toSummary(rule: RuleWithMetadata): RuleSummaryDto {
    return {
      id: rule.id,
      ruleUid: rule.ruleUid,
      name: rule.name,
      format: rule.format,
      severity: rule.severity,
      status: rule.status,
      queryLanguage: rule.queryLanguage,
      dialect: rule.dialect,
      path: rule.path,
      validationStatus: rule.validationStatus,
      deploymentStatus: rule.deploymentStatus,
      tactics: facet(rule, RuleMetadataKind.TACTIC),
      techniques: facet(rule, RuleMetadataKind.TECHNIQUE),
      currentCommitSha: rule.currentCommitSha,
      updatedAt: rule.updatedAt.toISOString(),
    };
  }

  list(
    authz: AuthorizationContext,
    userId: string,
    query: RuleFilterQueryDto,
  ): Promise<Page<RuleSummaryDto>> {
    const cursor = decodeCursor(query.cursor);
    const metadataFilters: Prisma.RuleWhereInput[] = [];
    if (query.technique) {
      metadataFilters.push({
        metadata: {
          some: {
            kind: RuleMetadataKind.TECHNIQUE,
            OR: [{ value: query.technique }, { value: { startsWith: `${query.technique}.` } }],
          },
        },
      });
    }
    if (query.tactic)
      metadataFilters.push({
        metadata: { some: { kind: RuleMetadataKind.TACTIC, value: query.tactic } },
      });
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const rows = await tx.rule.findMany({
        where: {
          AND: [
            { tenantId: authz.tenantId, repositoryId: authz.repositoryId ?? '', deletedAt: null },
            query.severity?.length ? { severity: { in: query.severity as never } } : {},
            query.status?.length ? { status: { in: query.status as never } } : {},
            query.validationStatus ? { validationStatus: query.validationStatus as never } : {},
            query.language ? { queryLanguage: query.language } : {},
            query.q ? { name: { contains: query.q, mode: 'insensitive' } } : {},
            ...metadataFilters,
            afterCursor(cursor, 'id'),
          ],
        },
        include: { metadata: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: query.limit + 1,
      });
      return toPage(
        rows,
        query.limit,
        (r) => r,
        (r) => this.toSummary(r),
      );
    });
  }

  get(authz: AuthorizationContext, userId: string, ruleId: string): Promise<RuleDetailDto> {
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const rule = await tx.rule.findFirst({
        where: {
          id: ruleId,
          tenantId: authz.tenantId,
          repositoryId: authz.repositoryId ?? '',
          deletedAt: null,
        },
        include: {
          metadata: true,
          repository: { select: { id: true, ownerSlug: true, name: true } },
        },
      });
      if (!rule) throw new NotFoundException();
      return {
        ...this.toSummary(rule),
        description: rule.description,
        author: rule.author,
        category: rule.category,
        queryText: rule.queryText,
        platforms: facet(rule, RuleMetadataKind.PLATFORM),
        telemetry: facet(rule, RuleMetadataKind.TELEMETRY),
        dataSources: facet(rule, RuleMetadataKind.DATA_SOURCE),
        tags: facet(rule, RuleMetadataKind.TAG),
        falsePositives: (rule.falsePositives as string[]) ?? [],
        references: (rule.references as string[]) ?? [],
        validationIssues: (rule.validationIssues as unknown as ValidationIssue[]) ?? [],
        repository: {
          id: rule.repository.id,
          fullName: `${rule.repository.ownerSlug}/${rule.repository.name}`,
        },
      };
    });
  }

  versions(authz: AuthorizationContext, userId: string, ruleId: string): Promise<RuleVersionDto[]> {
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const rule = await tx.rule.findFirst({
        where: { id: ruleId, tenantId: authz.tenantId, repositoryId: authz.repositoryId ?? '' },
        select: { id: true },
      });
      if (!rule) throw new NotFoundException();
      const versions = await tx.ruleVersion.findMany({
        where: { ruleId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      return versions.map((v) => ({
        id: v.id,
        commitSha: v.commitSha,
        path: v.path,
        validationStatus: v.validationStatus,
        validationIssues: (v.validationIssues as unknown as ValidationIssue[]) ?? [],
        document: v.document,
        createdAt: v.createdAt.toISOString(),
      }));
    });
  }

  indexStatus(authz: AuthorizationContext, userId: string): Promise<IndexStatusDto> {
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const r = await RepositoriesService.load(tx, authz.tenantId, authz.repositoryId ?? '');
      return {
        status: r.indexStatus,
        commitSha: r.indexedCommitSha,
        indexedAt: r.indexedAt?.toISOString() ?? null,
        report: r.indexReport,
      };
    });
  }

  async reindex(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    meta: RequestMeta,
  ): Promise<{ status: string }> {
    const repositoryId = authz.repositoryId ?? '';
    await this.events.enqueue(
      DetectionJobName.INDEX_REPOSITORY,
      authz.tenantId,
      repositoryId,
      'manual',
      meta.requestId,
    );
    await this.events.enqueue(
      DetectionJobName.SYNC_REPOSITORY_SEARCH,
      authz.tenantId,
      repositoryId,
      'manual',
      meta.requestId,
    );
    await this.db.tenant(authz.tenantId, actor.userId, (tx) =>
      this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: 'rules.reindex_requested' as AuditAction,
          targetType: 'repository',
          targetId: repositoryId,
        },
        meta,
      ),
    );
    return { status: 'queued' };
  }

  /** Stateless validation of one rule document (editor / CI). */
  async validateContent(content: string) {
    const { catalog } = await this.catalog.get();
    const result = parseRuleFile(content, catalog);
    if (result.kind === 'not-a-rule') {
      return { kind: result.kind, validationStatus: null, issues: [], rule: null };
    }
    if (result.kind === 'invalid') {
      return { kind: result.kind, validationStatus: 'INVALID', issues: result.issues, rule: null };
    }
    const syntax = await this.querySyntax([{ id: 'rule', rule: result.rule }]);
    const checked = mergeIssues(result.issues, syntax.get('rule') ?? []);
    return {
      kind: result.kind,
      validationStatus: checked.status,
      issues: checked.issues,
      rule: result.rule,
    };
  }

  /** Query syntax via the converter; an outage degrades to a warning (ADR-0014). */
  private async querySyntax(
    rules: { id: string; rule: NormalizedRule }[],
  ): Promise<Map<string, ValidationIssue[]>> {
    const out = new Map<string, ValidationIssue[]>();
    const items = rules.flatMap(({ id, rule }) => {
      const dialect = converterDialectFor(rule.query.language, rule.query.dialect);
      return dialect && rule.query.text.length <= 65_536
        ? [{ id, dialect, query: rule.query.text }]
        : [];
    });
    for (let i = 0; i < items.length; i += 500) {
      const chunk = items.slice(i, i + 500);
      try {
        const { results } = await this.converter.validateBatch(chunk);
        for (const r of results) out.set(r.id, querySyntaxIssues(r));
      } catch {
        for (const item of chunk) out.set(item.id, [QUERY_SYNTAX_UNCHECKED]);
      }
    }
    return out;
  }

  /** Validates every rule file at a ref (e.g. a pull request branch) without persisting anything. */
  async validateRef(authz: AuthorizationContext, userId: string, query: ValidateRefQueryDto) {
    const repository = await this.db.tenant(authz.tenantId, userId, (tx) =>
      RepositoriesService.load(tx, authz.tenantId, authz.repositoryId ?? ''),
    );
    const instance = await this.git.instance(repository.gitInstanceId);
    const { catalog } = await this.catalog.get();
    const scan = await forgejoCall(() =>
      scanRuleFiles(
        forgejoRuleFileSource(instance.client, repository.forgejoOwner, repository.forgejoName),
        query.ref ?? repository.defaultBranch,
        catalog,
        { maxFiles: this.config.DETECTION_VALIDATE_MAX_FILES },
      ),
    );
    if (!scan.commitSha) throw new NotFoundException('Ref not found');
    // Same ownership rule as the indexer: the indexed owner keeps its id,
    // otherwise the lexicographically first path.
    const indexedPaths = await this.db.tenant(authz.tenantId, userId, (tx) =>
      tx.rule.findMany({
        where: { repositoryId: repository.id, deletedAt: null },
        select: { ruleUid: true, path: true },
      }),
    );
    const indexedPathOf = new Map(indexedPaths.map((r) => [r.ruleUid, r.path]));
    const parsed = scan.files.filter(
      (f) => f.result !== 'skipped' && f.result.kind !== 'not-a-rule',
    );
    const pathsByUid = new Map<string, string[]>();
    for (const f of parsed) {
      const r = f.result as Exclude<typeof f.result, 'skipped'>;
      if (r.kind === 'rule')
        pathsByUid.set(r.rule.uid, [...(pathsByUid.get(r.rule.uid) ?? []), f.path]);
    }
    const ownerOf = (ruleUid: string) => {
      const paths = pathsByUid.get(ruleUid) ?? [];
      const indexed = indexedPathOf.get(ruleUid);
      return indexed && paths.includes(indexed) ? indexed : [...paths].sort()[0];
    };
    const syntax = await this.querySyntax(
      parsed.flatMap((f) => {
        const r = f.result as Exclude<typeof f.result, 'skipped'>;
        return r.kind === 'rule' ? [{ id: f.path, rule: r.rule }] : [];
      }),
    );
    const files = parsed.map((f) => {
      const r = f.result as Exclude<typeof f.result, 'skipped'>;
      if (r.kind === 'rule') {
        const owner = ownerOf(r.rule.uid);
        const duplicate = owner !== f.path;
        const checked = mergeIssues(r.issues, syntax.get(f.path) ?? []);
        const issues = [...checked.issues];
        if (duplicate)
          issues.push({
            severity: 'error',
            code: 'rule.duplicate_id',
            message: `Rule id already used by ${owner}`,
          });
        return {
          path: f.path,
          ruleUid: r.rule.uid,
          name: r.rule.name,
          validationStatus: duplicate ? 'INVALID' : checked.status,
          issues,
        };
      }
      return {
        path: f.path,
        ruleUid: null,
        name: null,
        validationStatus: 'INVALID',
        issues: r.kind === 'invalid' ? r.issues : [],
      };
    });
    const count = (s: string) => files.filter((f) => f.validationStatus === s).length;
    return {
      commitSha: scan.commitSha,
      truncated: scan.truncated,
      summary: {
        files: files.length,
        valid: count('VALID'),
        warning: count('WARNING'),
        invalid: count('INVALID'),
      },
      files,
    };
  }
}
