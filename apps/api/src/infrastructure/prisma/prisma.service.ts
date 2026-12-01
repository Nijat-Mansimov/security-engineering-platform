import { databaseUrlWithPool } from '@sep/configuration';
import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@sep/database';
import { API_CONFIG, ApiConfig } from '../../config/api-config';

/**
 * Connects lazily on first query so the process stays live (and reports
 * not-ready) while PostgreSQL is unavailable, instead of crash-looping.
 *
 * Phase 1: tenant-owned queries must go through a transaction-scoped tenant
 * context helper (set_config('app.tenant_id', ..., true)); see ADR-0004.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(@Inject(API_CONFIG) config: ApiConfig) {
    super({ datasourceUrl: databaseUrlWithPool(config), log: ['warn', 'error'] });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
