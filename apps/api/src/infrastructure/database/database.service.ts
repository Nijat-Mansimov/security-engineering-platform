import { Injectable } from '@nestjs/common';
import { withDbContext, type DbContext, type DbTransaction } from '@sep/database';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Data-access entry point for modules (ADR-0004):
 *   - tenant(): tenant-owned tables, RLS context = tenant (+ acting user)
 *   - user():   cross-tenant view of the acting user's own memberships
 *   - global(): platform tables without tenant ownership (users, catalogue)
 * Modules must not use PrismaService directly for tenant-owned tables.
 */
@Injectable()
export class DatabaseService {
  constructor(private readonly prisma: PrismaService) {}

  tenant<T>(tenantId: string, userId: string | null, fn: (tx: DbTransaction) => Promise<T>) {
    return withDbContext(this.prisma, { tenantId, userId }, fn);
  }

  user<T>(userId: string, fn: (tx: DbTransaction) => Promise<T>) {
    return withDbContext(this.prisma, { tenantId: null, userId }, fn);
  }

  context<T>(context: DbContext, fn: (tx: DbTransaction) => Promise<T>) {
    return withDbContext(this.prisma, context, fn);
  }

  get global(): PrismaService {
    return this.prisma;
  }
}
