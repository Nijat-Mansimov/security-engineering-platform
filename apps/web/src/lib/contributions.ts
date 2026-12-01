/** Layout helpers for the profile contribution graph (UTC days, weeks start on Sunday). */

export interface GraphCell {
  date: string;
  count: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface GraphLayout {
  /** Columns of 7 (Sunday..Saturday); null = outside the range. */
  weeks: (GraphCell | null)[][];
  /** Month label at the column where that month's first in-range day falls. */
  months: { column: number; label: string }[];
  max: number;
}

const DAY_MS = 86_400_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const parseDay = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** 0 = none; 1..4 = quartiles of the busiest day (like GitHub). */
export function contributionLevel(count: number, max: number): GraphCell['level'] {
  if (count <= 0 || max <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil((count / max) * 4))) as GraphCell['level'];
}

export function buildGraph(from: string, to: string, days: { date: string; count: number }[]): GraphLayout {
  const counts = new Map(days.map((d) => [d.date, d.count]));
  const max = days.reduce((m, d) => Math.max(m, d.count), 0);
  const start = parseDay(from);
  const end = parseDay(to);
  const first = start - new Date(start).getUTCDay() * DAY_MS;
  const weeks: (GraphCell | null)[][] = [];
  const months: GraphLayout['months'] = [];
  let lastMonth = -1;
  for (let week = first, column = 0; week <= end; week += 7 * DAY_MS, column += 1) {
    const cells: (GraphCell | null)[] = [];
    for (let d = 0; d < 7; d += 1) {
      const ms = week + d * DAY_MS;
      if (ms < start || ms > end) {
        cells.push(null);
        continue;
      }
      const date = isoDay(ms);
      const count = counts.get(date) ?? 0;
      cells.push({ date, count, level: contributionLevel(count, max) });
      const month = new Date(ms).getUTCMonth();
      if (month !== lastMonth) {
        lastMonth = month;
        // Skip a label that would collide with the previous one (< 2 columns apart).
        const prev = months[months.length - 1];
        if (!prev || column - prev.column >= 2) months.push({ column, label: MONTHS[month]! });
      }
    }
    weeks.push(cells);
  }
  return { weeks, months, max };
}

export function formatContributionDay(date: string): string {
  const ms = parseDay(date);
  const d = new Date(ms);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

export function formatMonth(month: string): { name: string; year: string } {
  const names = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  return { name: names[+month.slice(5, 7) - 1] ?? month, year: month.slice(0, 4) };
}
