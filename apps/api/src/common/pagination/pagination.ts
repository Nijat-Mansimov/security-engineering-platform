import { BadRequestException } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { ErrorCode } from '@sep/shared-types';

/** Cursor pagination over (created_at, id) — stable under concurrent inserts. */
export class PaginationQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;

  @ApiPropertyOptional({ description: 'Opaque cursor from a previous page (nextCursor)' })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  cursor?: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface CursorPosition {
  createdAt: Date;
  id: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function encodeCursor(position: CursorPosition): string {
  return Buffer.from(
    JSON.stringify({ t: position.createdAt.toISOString(), i: position.id }),
  ).toString('base64url');
}

export function decodeCursor(cursor: string | undefined): CursorPosition | null {
  if (!cursor) return null;
  const invalid = () =>
    new BadRequestException({ code: ErrorCode.BAD_REQUEST, message: 'Invalid cursor' });
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalid();
  }
  if (typeof parsed !== 'object' || parsed === null) throw invalid();
  const { t, i } = parsed as { t?: unknown; i?: unknown };
  if (typeof t !== 'string' || typeof i !== 'string' || !UUID_RE.test(i)) throw invalid();
  const createdAt = new Date(t);
  if (Number.isNaN(createdAt.getTime())) throw invalid();
  return { createdAt, id: i };
}

/**
 * Prisma `where` fragment selecting rows strictly after the cursor for the
 * ordering `createdAt <direction>, <idField> <direction>`.
 */
export function afterCursor(
  cursor: CursorPosition | null,
  idField: string,
  direction: 'asc' | 'desc' = 'asc',
): Record<string, unknown> {
  if (!cursor) return {};
  const op = direction === 'asc' ? 'gt' : 'lt';
  return {
    OR: [
      { createdAt: { [op]: cursor.createdAt } },
      { createdAt: cursor.createdAt, [idField]: { [op]: cursor.id } },
    ],
  };
}

/** Rows must have been fetched with `take: limit + 1`. */
export function toPage<R, T>(
  rows: R[],
  limit: number,
  position: (row: R) => CursorPosition,
  map: (row: R) => T,
): Page<T> {
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows[pageRows.length - 1];
  return {
    items: pageRows.map(map),
    nextCursor: hasMore && last ? encodeCursor(position(last)) : null,
  };
}

// ---- Page-number cursors for lists proxied from the Git service ----------

const MAX_PAGE = 1000;

export function encodePageCursor(page: number): string {
  return Buffer.from(JSON.stringify({ p: page })).toString('base64url');
}

export function decodePageCursor(cursor: string | undefined): number {
  if (!cursor) return 1;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { p?: unknown };
    if (
      typeof parsed.p === 'number' &&
      Number.isInteger(parsed.p) &&
      parsed.p >= 1 &&
      parsed.p <= MAX_PAGE
    ) {
      return parsed.p;
    }
  } catch {
    // fall through
  }
  throw new BadRequestException({ code: ErrorCode.BAD_REQUEST, message: 'Invalid cursor' });
}

export function pageResult<T>(
  items: T[],
  page: number,
  limit: number,
  total: number | null,
): Page<T> {
  const hasMore = total !== null ? page * limit < total : items.length === limit;
  return { items, nextCursor: hasMore && page < MAX_PAGE ? encodePageCursor(page + 1) : null };
}
