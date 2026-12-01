import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConverterClient } from '@sep/api-contracts';
import {
  QUERY_SYNTAX_UNCHECKED,
  buildCatalog,
  mergeIssues,
  querySyntaxIssues,
  scanRuleFiles,
  type AttackCatalog,
  type NormalizedRule,
  type ValidationIssue,
} from '@sep/detection';
import {
  Prisma,
  RepositoryIndexStatus,
  RuleFormat,
  RuleMetadataKind,
  RuleSeverity,
  RuleStatus,
  RuleValidationStatus,
  loadAttackCatalogData,
  withDbContext,
  type DbTransaction,
} from '@sep/database';
import { ForgejoClient, forgejoRuleFileSource } from '@sep/forgejo';
import { OpenSearchClient, RULES_INDEX, RULES_INDEX_DEFINITION } from '@sep/search';
import { converterDialectFor } from '@sep/shared-types';
import { WORKER_CONFIG, type WorkerConfig } from '../../config/worker-config';
import { PrismaService } from '../../infrastructure/infrastructure.module';
import { CONVERTER_CLIENT } from '../conversion/converter-client';
import { toSearchDocument } from './search-documents';

export class IndexingInProgressError extends Error {
  constructor() {
    super('Repository is being indexed by another job — will retry');
  }
}

export interface IndexResult {
  commitSha: string | null;
  rules: number;
  changed: number;
  deleted: number;
  invalidFiles: number;
}

const FORMAT: Record<NormalizedRule['format'], RuleFormat> = {
  'sep.detection/v1': RuleFormat.SEP_DETECTION_V1,
  sigma: RuleFormat.SIGMA,
};

const CATALOG_TTL_MS = 10 * 60_000;
const MAX_REPORTED_PROBLEMS = 50;

function facets(rule: NormalizedRule): { kind: RuleMetadataKind; value: string }[] {
  const pairs: [RuleMetadataKind, string[]][] = [
    [RuleMetadataKind.TACTIC, rule.tactics],
    [RuleMetadataKind.TECHNIQUE, rule.techniques],
    [RuleMetadataKind.TELEMETRY, rule.telemetry],
    [RuleMetadataKind.DATA_SOURCE, rule.dataSources],
    [RuleMetadataKind.PLATFORM, rule.platforms],
    [RuleMetadataKind.TAG, rule.tags],
  ];
  const seen = new Set<string>();
  const out: { kind: RuleMetadataKind; value: string }[] = [];
  for (const [kind, values] of pairs) {
    for (const raw of values) {
      const value = raw.trim().slice(0, 200);
      const key = `${kind}:${value}`;
      if (value && !seen.has(key)) {
        seen.add(key);
        out.push({ kind, value });
      }
    }
  }
  return out;
}

/**
 * Indexes the default branch of a repository (ADR-0013):
 *   Git (source of truth) -> rules / rule_versions / rule_metadata -> OpenSearch.
 * Idempotent and incremental (unchanged blobs are not re-read). Always indexes
 * the branch head at execution time, so out-of-order jobs converge.
 */
@Injectable()
export class RuleIndexer {
  private readonly logger = new Logger(RuleIndexer.name);
  private readonly search: OpenSearchClient;
  private catalog: { value: AttackCatalog; loadedAt: number } | undefined;
  private indexReady = false;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
    @Inject(CONVERTER_CLIENT) private readonly converter: ConverterClient,
  ) {
    this.search = new OpenSearchClient({
      url: config.OPENSEARCH_URL,
      username: config.OPENSEARCH_USERNAME,
      password: config.OPENSEARCH_PASSWORD,
    });
  }

  private async attackCatalog(): Promise<AttackCatalog> {
    if (!this.catalog || Date.now() - this.catalog.loadedAt > CATALOG_TTL_MS) {
      this.catalog = {
        value: buildCatalog(await loadAttackCatalogData(this.prisma)),
        loadedAt: Date.now(),
      };
    }
    return this.catalog.value;
  }

  private async ensureSearchIndex(): Promise<void> {
    if (this.indexReady) return;
    await this.search.ensureIndex(RULES_INDEX, RULES_INDEX_DEFINITION);
    this.indexReady = true;
  }

  async index(
    client: ForgejoClient,
    tenantId: string,
    repositoryId: string,
  ): Promise<IndexResult | null> {
    // Serialise runs per repository; a concurrent job retries later.
    return this.prisma.$transaction(
      async (lockTx) => {
        const rows = await lockTx.$queryRaw<{ locked: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(hashtextextended(${`rule-index:${repositoryId}`}, 0)) AS locked`;
        if (!rows[0]?.locked) throw new IndexingInProgressError();
        return this.indexLocked(client, tenantId, repositoryId);
      },
      { timeout: 15 * 60_000, maxWait: 10_000 },
    );
  }

  private async indexLocked(
    client: ForgejoClient,
    tenantId: string,
    repositoryId: string,
  ): Promise<IndexResult | null> {
    const repository = await withDbContext(this.prisma, { tenantId }, (tx) =>
      tx.repository.findUnique({ where: { tenantId_id: { tenantId, id: repositoryId } } }),
    );
    if (!repository) return null; // deleted meanwhile

    await withDbContext(this.prisma, { tenantId }, (tx) =>
      tx.repository.update({
        where: { id: repositoryId },
        data: { indexStatus: RepositoryIndexStatus.INDEXING },
      }),
    );
    try {
      const catalog = await this.attackCatalog();
      const existing = await withDbContext(this.prisma, { tenantId }, (tx) =>
        tx.rule.findMany({
          where: { repositoryId },
          select: { id: true, ruleUid: true, path: true, blobSha: true, deletedAt: true },
        }),
      );
      const liveByPath = new Map(existing.filter((r) => !r.deletedAt).map((r) => [r.path, r]));

      const scan = await scanRuleFiles(
        forgejoRuleFileSource(client, repository.forgejoOwner, repository.forgejoName),
        repository.defaultBranch,
        catalog,
        {
          maxFiles: this.config.DETECTION_MAX_FILES,
          skip: (path, sha) => liveByPath.get(path)?.blobSha === sha,
        },
      );
      const commitSha = scan.commitSha;
      const seen = new Set<string>();
      const changed = new Set<string>();
      const invalidFiles: { path: string; issues: ValidationIssue[] }[] = [];
      const duplicates: { uid: string; path: string; firstPath: string }[] = [];

      // Deterministic ownership of rule ids: the path that already owns an id
      // keeps it; otherwise the lexicographically first path wins. Every
      // other file declaring the same id is reported as a duplicate.
      const liveById = new Map(existing.filter((r) => !r.deletedAt).map((r) => [r.id, r]));
      const uidOf = (file: (typeof scan.files)[number]): string | null => {
        if (file.result === 'skipped') return liveByPath.get(file.path)?.ruleUid ?? null;
        return file.result.kind === 'rule' ? file.result.rule.uid : null;
      };
      const owners = new Map<string, string>();
      const pathsByUid = new Map<string, string[]>();
      for (const file of scan.files) {
        const fileUid = uidOf(file);
        if (fileUid) pathsByUid.set(fileUid, [...(pathsByUid.get(fileUid) ?? []), file.path]);
      }
      const currentPathOfUid = new Map([...liveById.values()].map((r) => [r.ruleUid, r.path]));
      for (const [ruleUid, paths] of pathsByUid) {
        const current = currentPathOfUid.get(ruleUid);
        owners.set(ruleUid, current && paths.includes(current) ? current : [...paths].sort()[0]!);
      }

      // Query syntax of changed rules is checked by the converter (ADR-0014).
      const syntax = await this.querySyntax(
        scan.files.flatMap((file) =>
          file.result !== 'skipped' && file.result.kind === 'rule'
            ? [{ path: file.path, rule: file.result.rule }]
            : [],
        ),
      );

      for (const file of scan.files) {
        const prior = liveByPath.get(file.path);
        const fileUid = uidOf(file);
        if (fileUid && owners.get(fileUid) !== file.path) {
          duplicates.push({ uid: fileUid, path: file.path, firstPath: owners.get(fileUid)! });
          continue;
        }
        if (file.result === 'skipped') {
          if (prior) seen.add(prior.id);
          continue;
        }
        const result = file.result;
        if (result.kind === 'not-a-rule') continue;
        if (result.kind === 'invalid') {
          invalidFiles.push({ path: file.path, issues: result.issues });
          if (prior) {
            // The file still exists but no longer parses: keep the rule, mark it invalid.
            seen.add(prior.id);
            changed.add(prior.id);
            await withDbContext(this.prisma, { tenantId }, (tx) =>
              tx.rule.update({
                where: { id: prior.id },
                data: {
                  validationStatus: RuleValidationStatus.INVALID,
                  validationIssues: result.issues as unknown as Prisma.InputJsonValue,
                  blobSha: file.blobSha,
                  currentCommitSha: commitSha,
                },
              }),
            );
          }
          continue;
        }
        const checked = mergeIssues(result.issues, syntax.get(file.path) ?? []);
        if (checked.status === 'INVALID' && result.validationStatus !== 'INVALID') {
          invalidFiles.push({ path: file.path, issues: checked.issues });
        }
        const ruleId = await withDbContext(this.prisma, { tenantId }, (tx) =>
          this.upsertRule(
            tx,
            tenantId,
            repositoryId,
            file.path,
            file.blobSha,
            commitSha,
            result.rule,
            checked.status,
            checked.issues,
          ),
        );
        seen.add(ruleId);
        changed.add(ruleId);
      }

      const toDelete = existing.filter((r) => !r.deletedAt && !seen.has(r.id)).map((r) => r.id);
      if (toDelete.length > 0) {
        await withDbContext(this.prisma, { tenantId }, (tx) =>
          tx.rule.updateMany({ where: { id: { in: toDelete } }, data: { deletedAt: new Date() } }),
        );
      }
      // Unchanged rules point at the new head commit.
      await withDbContext(this.prisma, { tenantId }, (tx) =>
        tx.rule.updateMany({
          where: { repositoryId, deletedAt: null },
          data: { currentCommitSha: commitSha },
        }),
      );

      await this.pushToSearch(tenantId, repositoryId, [...changed], toDelete);

      const liveCount = await withDbContext(this.prisma, { tenantId }, (tx) =>
        tx.rule.count({ where: { repositoryId, deletedAt: null } }),
      );
      await withDbContext(this.prisma, { tenantId }, (tx) =>
        tx.repository.update({
          where: { id: repositoryId },
          data: {
            indexStatus: scan.truncated
              ? RepositoryIndexStatus.PARTIAL
              : RepositoryIndexStatus.INDEXED,
            indexedCommitSha: commitSha,
            indexedAt: new Date(),
            indexReport: {
              commitSha,
              candidates: scan.candidates,
              rules: liveCount,
              changed: changed.size,
              deleted: toDelete.length,
              truncated: scan.truncated,
              invalidFiles: invalidFiles.slice(0, MAX_REPORTED_PROBLEMS),
              duplicates: duplicates.slice(0, MAX_REPORTED_PROBLEMS),
            } as unknown as Prisma.InputJsonValue,
          },
        }),
      );
      this.logger.log(
        {
          tenantId,
          repositoryId,
          commitSha,
          rules: liveCount,
          changed: changed.size,
          deleted: toDelete.length,
        },
        'Repository indexed',
      );
      return {
        commitSha,
        rules: liveCount,
        changed: changed.size,
        deleted: toDelete.length,
        invalidFiles: invalidFiles.length,
      };
    } catch (error) {
      await withDbContext(this.prisma, { tenantId }, (tx) =>
        tx.repository.update({
          where: { id: repositoryId },
          data: {
            indexStatus: RepositoryIndexStatus.FAILED,
            indexReport: {
              error: error instanceof Error ? error.message.slice(0, 300) : 'unknown',
            },
          },
        }),
      ).catch(() => undefined);
      throw error;
    }
  }

  /** Converter verdict per path; converter outages degrade to a warning, never fail indexing. */
  private async querySyntax(
    rules: { path: string; rule: NormalizedRule }[],
  ): Promise<Map<string, ValidationIssue[]>> {
    const out = new Map<string, ValidationIssue[]>();
    const items = rules.flatMap(({ path, rule }) => {
      const dialect = converterDialectFor(rule.query.language, rule.query.dialect);
      return dialect && rule.query.text.length <= 65_536
        ? [{ id: path, dialect, query: rule.query.text }]
        : [];
    });
    for (let i = 0; i < items.length; i += 500) {
      const chunk = items.slice(i, i + 500);
      try {
        const { results } = await this.converter.validateBatch(chunk);
        for (const r of results) out.set(r.id, querySyntaxIssues(r));
      } catch (error) {
        this.logger.warn(
          { reason: error instanceof Error ? error.name : 'unknown', rules: chunk.length },
          'query syntax validation skipped',
        );
        for (const item of chunk) out.set(item.id, [QUERY_SYNTAX_UNCHECKED]);
      }
    }
    return out;
  }

  private async upsertRule(
    tx: DbTransaction,
    tenantId: string,
    repositoryId: string,
    path: string,
    blobSha: string,
    commitSha: string | null,
    rule: NormalizedRule,
    validationStatus: 'VALID' | 'WARNING' | 'INVALID',
    issues: ValidationIssue[],
  ): Promise<string> {
    const data = {
      path,
      format: FORMAT[rule.format],
      name: rule.name.slice(0, 255),
      description: rule.description,
      author: rule.author?.slice(0, 255) ?? null,
      severity: rule.severity ? (rule.severity.toUpperCase() as RuleSeverity) : null,
      category: rule.category?.slice(0, 100) ?? null,
      status: rule.status ? (rule.status.toUpperCase() as RuleStatus) : null,
      queryLanguage: rule.query.language,
      dialect: rule.query.dialect,
      queryText: rule.query.text,
      falsePositives: rule.falsePositives,
      references: rule.references,
      validationStatus: validationStatus as RuleValidationStatus,
      validationIssues: issues as unknown as Prisma.InputJsonValue,
      currentCommitSha: commitSha,
      blobSha,
      deletedAt: null,
    };
    const saved = await tx.rule.upsert({
      where: { repositoryId_ruleUid: { repositoryId, ruleUid: rule.uid } },
      create: { tenantId, repositoryId, ruleUid: rule.uid, ...data },
      update: data,
      select: { id: true },
    });
    if (commitSha) {
      await tx.ruleVersion.createMany({
        data: [
          {
            tenantId,
            ruleId: saved.id,
            commitSha,
            blobSha,
            path,
            document: rule as unknown as Prisma.InputJsonValue,
            validationStatus: validationStatus as RuleValidationStatus,
            validationIssues: issues as unknown as Prisma.InputJsonValue,
          },
        ],
        skipDuplicates: true,
      });
    }
    await tx.ruleMetadata.deleteMany({ where: { ruleId: saved.id } });
    const metadata = facets(rule);
    if (metadata.length > 0) {
      await tx.ruleMetadata.createMany({
        data: metadata.map((m) => ({ tenantId, ruleId: saved.id, ...m })),
      });
    }
    return saved.id;
  }

  private async pushToSearch(
    tenantId: string,
    repositoryId: string,
    changed: string[],
    deleted: string[],
  ): Promise<void> {
    await this.ensureSearchIndex();
    const { repository, rules } = await withDbContext(this.prisma, { tenantId }, async (tx) => ({
      repository: await tx.repository.findUniqueOrThrow({ where: { id: repositoryId } }),
      rules: changed.length
        ? await tx.rule.findMany({
            where: { id: { in: changed }, deletedAt: null },
            include: { metadata: true },
          })
        : [],
    }));
    await this.search.bulk(RULES_INDEX, [
      ...rules.map((r) => ({ index: { id: r.id, doc: toSearchDocument(r, repository) } })),
      ...deleted.map((id) => ({ delete: { id } })),
    ]);
  }

  /** Rebuilds all search documents of a repository (visibility, rename, transfer). */
  async syncSearch(tenantId: string, repositoryId: string): Promise<number> {
    await this.ensureSearchIndex();
    await this.search.deleteByQuery(RULES_INDEX, { term: { repository_id: repositoryId } });
    const data = await withDbContext(this.prisma, { tenantId }, async (tx) => {
      const repository = await tx.repository.findUnique({
        where: { tenantId_id: { tenantId, id: repositoryId } },
      });
      if (!repository) return null;
      const rules = await tx.rule.findMany({
        where: { repositoryId, deletedAt: null },
        include: { metadata: true },
      });
      return { repository, rules };
    });
    if (!data) return 0;
    for (let i = 0; i < data.rules.length; i += 500) {
      await this.search.bulk(
        RULES_INDEX,
        data.rules
          .slice(i, i + 500)
          .map((r) => ({ index: { id: r.id, doc: toSearchDocument(r, data.repository) } })),
      );
    }
    return data.rules.length;
  }

  async deleteFromSearch(repositoryId: string): Promise<void> {
    await this.ensureSearchIndex();
    await this.search.deleteByQuery(RULES_INDEX, { term: { repository_id: repositoryId } });
  }
}
