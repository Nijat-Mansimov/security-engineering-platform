import {
  baseUsername,
  isValidHandle,
  normalizeHandle,
  withRandomSuffix,
  HANDLE_PATTERN,
} from './handles';

describe('handles', () => {
  it.each([
    ['Alice', 'alice'],
    ['john.doe', 'john-doe'],
    ['  --Weird__Name--  ', 'weird-name'],
    ['Ünïcödé', 'unicode'],
    ['a'.repeat(60), 'a'.repeat(39)],
  ])('normalizes %p to %p', (raw, expected) => {
    expect(normalizeHandle(raw)).toBe(expected);
  });

  it.each(['', '---', '@@@', '中文'])('returns null for %p', (raw) => {
    expect(normalizeHandle(raw)).toBeNull();
  });

  it('prefers preferred_username, falls back to e-mail local part, then "user"', () => {
    expect(baseUsername({ preferredUsername: 'Bob', email: 'x@y.z' })).toBe('bob');
    expect(baseUsername({ preferredUsername: 'carol@corp.example', email: null })).toBe('carol');
    expect(baseUsername({ preferredUsername: null, email: 'dave.smith@corp.example' })).toBe(
      'dave-smith',
    );
    expect(baseUsername({ preferredUsername: null, email: null })).toBe('user');
  });

  it('never derives reserved handles', () => {
    expect(baseUsername({ preferredUsername: 'admin', email: 'root@x.y' })).toBe('user');
    expect(isValidHandle('admin')).toBe(false);
    expect(isValidHandle('api')).toBe(false);
    expect(isValidHandle('acme-soc')).toBe(true);
  });

  it('suffixed handles stay valid and within length', () => {
    const h = withRandomSuffix('a'.repeat(39));
    expect(h.length).toBeLessThanOrEqual(39);
    expect(HANDLE_PATTERN.test(h)).toBe(true);
  });
});
