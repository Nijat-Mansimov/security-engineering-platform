import { BadRequestException } from '@nestjs/common';
import { afterCursor, decodeCursor, encodeCursor, toPage } from './pagination';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('cursor pagination', () => {
  it('round-trips cursors', () => {
    const position = { createdAt: new Date('2026-11-21T10:00:00.123Z'), id: id(1) };
    expect(decodeCursor(encodeCursor(position))).toEqual(position);
  });

  it.each([
    '!!!',
    Buffer.from('{}').toString('base64url'),
    Buffer.from('{"t":"x","i":"y"}').toString('base64url'),
  ])('rejects invalid cursor %p', (cursor) => {
    expect(() => decodeCursor(cursor)).toThrow(BadRequestException);
  });

  it('builds a strict "after" condition', () => {
    const c = { createdAt: new Date(0), id: id(5) };
    expect(afterCursor(c, 'id')).toEqual({
      OR: [{ createdAt: { gt: c.createdAt } }, { createdAt: c.createdAt, id: { gt: id(5) } }],
    });
    expect(afterCursor(null, 'id')).toEqual({});
    expect(JSON.stringify(afterCursor(c, 'id', 'desc'))).toContain('"lt"');
  });

  it('emits nextCursor only when more rows exist', () => {
    const rows = [1, 2, 3].map((n) => ({ createdAt: new Date(n), id: id(n) }));
    const page = toPage(
      rows,
      2,
      (r) => r,
      (r) => r.id,
    );
    expect(page.items).toEqual([id(1), id(2)]);
    expect(decodeCursor(page.nextCursor ?? undefined)?.id).toBe(id(2));
    expect(
      toPage(
        rows.slice(0, 2),
        2,
        (r) => r,
        (r) => r.id,
      ).nextCursor,
    ).toBeNull();
  });
});
