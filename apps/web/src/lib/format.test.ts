import { formatBytes, formatMoney, initials, relativeTime } from './format';

describe('format', () => {
  it('formats relative time', () => {
    const now = Date.parse('2026-11-22T12:00:00Z');
    expect(relativeTime('2026-11-22T09:00:00Z', now)).toBe('3 hours ago');
    expect(relativeTime('2026-11-22T11:59:50Z', now)).toBe('just now');
    expect(relativeTime(null, now)).toBe('—');
  });
  it('formats bytes, money and initials', () => {
    expect(formatBytes(1073741824)).toBe('1.0 GB');
    expect(formatMoney(4900, 'USD')).toBe('$49');
    expect(formatMoney(0, 'USD')).toBe('Free');
    expect(formatMoney(null, null)).toBe('Custom');
    expect(initials('Alice Doe')).toBe('AD');
  });
});
