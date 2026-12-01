import { Injectable } from '@nestjs/common';
import { buildCatalog, type AttackCatalog } from '@sep/detection';
import { loadAttackCatalogData } from '@sep/database';
import { DatabaseService } from '../../infrastructure/database/database.service';

const TTL_MS = 10 * 60_000;

/** Cached MITRE ATT&CK catalogue (reference data, global, read-only). */
@Injectable()
export class AttackCatalogService {
  private cache:
    | {
        catalog: AttackCatalog;
        data: Awaited<ReturnType<typeof loadAttackCatalogData>>;
        at: number;
      }
    | undefined;

  constructor(private readonly db: DatabaseService) {}

  async get() {
    if (!this.cache || Date.now() - this.cache.at > TTL_MS) {
      const data = await loadAttackCatalogData(this.db.global);
      this.cache = { catalog: buildCatalog(data), data, at: Date.now() };
    }
    return this.cache;
  }
}
