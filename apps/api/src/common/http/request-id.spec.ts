import { resolveRequestId } from './request-id';

describe('resolveRequestId', () => {
  it('accepts safe identifiers', () => {
    expect(resolveRequestId('abc-123_x.y:z')).toBe('abc-123_x.y:z');
  });

  it.each([undefined, '', 'has space', 'a'.repeat(129), 'new\nline', ['array']])(
    'generates a new id for %p',
    (input) => {
      const id = resolveRequestId(input);
      expect(id).not.toBe(input);
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
    },
  );
});
