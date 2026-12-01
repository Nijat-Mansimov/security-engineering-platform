import { describe, expect, it } from 'vitest';
import { randomUUIDv4, sha256 } from './insecure-context';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

describe('insecure-context shims', () => {
  it('computes SHA-256 exactly like the platform implementation', async () => {
    expect(hex(sha256(new Uint8Array()))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(hex(sha256(new TextEncoder().encode('abc')))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    // Lengths around the 55/56/64-byte padding boundaries and multi-byte text.
    for (const text of ['a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'ə'.repeat(300), 'x'.repeat(1000)]) {
      const bytes = new TextEncoder().encode(text);
      const reference = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
      expect(hex(sha256(bytes))).toBe(hex(reference));
    }
  });

  it('generates RFC 4122 v4 UUIDs', () => {
    const ids = new Set(Array.from({ length: 200 }, () => randomUUIDv4()));
    expect(ids.size).toBe(200);
    for (const id of ids)
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
