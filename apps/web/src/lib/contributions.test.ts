import { describe, expect, it } from 'vitest';
import { buildGraph, contributionLevel, formatContributionDay, formatMonth } from './contributions';

describe('contributionLevel', () => {
  it('maps counts to quartiles of the busiest day', () => {
    expect(contributionLevel(0, 10)).toBe(0);
    expect(contributionLevel(1, 10)).toBe(1);
    expect(contributionLevel(5, 10)).toBe(2);
    expect(contributionLevel(8, 10)).toBe(4);
    expect(contributionLevel(10, 10)).toBe(4);
  });
});

describe('buildGraph', () => {
  it('lays out a year in Sunday-first weeks with month labels', () => {
    const g = buildGraph('2025-11-23', '2026-11-23', [
      { date: '2026-11-22', count: 3 },
      { date: '2026-03-04', count: 1 },
    ]);
    expect(g.weeks).toHaveLength(53);
    expect(g.weeks.every((w) => w.length === 7)).toBe(true);
    expect(g.weeks[0]![0]!.date).toBe('2025-11-23'); // a Sunday
    const last = g.weeks[g.weeks.length - 1]!;
    expect(last[1]!.date).toBe('2026-11-23');
    expect(last[2]).toBeNull();
    expect(g.max).toBe(3);
    expect(last[0]).toMatchObject({ date: '2026-11-22', count: 3, level: 4 });
    expect(g.months[0]).toEqual({ column: 0, label: 'Nov' });
    expect(g.months.map((m) => m.label)).toContain('Mar');
  });

  it('pads a calendar year that does not start on Sunday', () => {
    const g = buildGraph('2026-01-01', '2026-12-31', []); // Thursday
    expect(g.weeks[0]!.slice(0, 4)).toEqual([null, null, null, null]);
    expect(g.weeks[0]![4]!.date).toBe('2026-01-01');
  });
});

describe('formatting', () => {
  it('formats days and months', () => {
    expect(formatContributionDay('2026-11-22')).toBe('Nov 22, 2026');
    expect(formatMonth('2026-11')).toEqual({ name: 'November', year: '2026' });
  });
});
