import { Injectable } from '@nestjs/common';
import { RuleMetadataKind } from '@sep/database';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { AttackCatalogService } from './attack-catalog.service';

/** ATT&CK coverage matrix over the rules a user can read in a workspace. */
@Injectable()
export class CoverageService {
  constructor(
    private readonly db: DatabaseService,
    private readonly authorization: AuthorizationService,
    private readonly catalog: AttackCatalogService,
  ) {}

  async coverage(userId: string, tenantId: string, repositoryId?: string) {
    let repositoryIds = await this.authorization.readableRepositoryIds(userId, tenantId);
    if (repositoryId) repositoryIds = repositoryIds.filter((id) => id === repositoryId);
    const { counts, totalRules } = await this.db.tenant(tenantId, userId, async (tx) => {
      const where = { tenantId, deletedAt: null, repositoryId: { in: repositoryIds } };
      const grouped = await tx.ruleMetadata.groupBy({
        by: ['value'],
        where: { tenantId, kind: RuleMetadataKind.TECHNIQUE, rule: where },
        _count: { ruleId: true },
      });
      return {
        counts: new Map(grouped.map((g) => [g.value, g._count.ruleId])),
        totalRules: await tx.rule.count({ where }),
      };
    });
    const { data } = await this.catalog.get();
    const parents = await this.db.global.mitreTechnique.findMany({
      where: { parentId: null },
      select: { id: true, name: true, tactics: true },
      orderBy: { id: 'asc' },
    });
    const subCount = (parentId: string) =>
      [...counts.entries()]
        .filter(([id]) => id.startsWith(`${parentId}.`))
        .reduce((n, [, c]) => n + c, 0);
    const tactics = data.tactics.map((tactic) => {
      const techniques = parents
        .filter((t) => t.tactics.includes(tactic.shortName))
        .map((t) => ({
          id: t.id,
          name: t.name,
          rules: counts.get(t.id) ?? 0,
          subTechniqueRules: subCount(t.id),
        }));
      const covered = techniques.filter((t) => t.rules + t.subTechniqueRules > 0).length;
      return {
        id: tactic.id,
        shortName: tactic.shortName,
        name: tactic.name,
        covered,
        total: techniques.length,
        techniques,
      };
    });
    return { catalogVersion: data.version, totalRules, tactics };
  }
}
