import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';
import { describe, it } from 'node:test';
import { decrypt, encrypt, parseKeyring } from './crypt.mjs';

const ring = (id = 'b1') => parseKeyring(`${id}:${randomBytes(32).toString('hex')}`);

async function run(fn, input, keyring) {
  const out = new PassThrough();
  const chunks = [];
  out.on('data', (c) => chunks.push(c));
  await fn(Readable.from([input]), out, keyring);
  return Buffer.concat(chunks);
}

describe('backup encryption', () => {
  it('round-trips multi-chunk data without leaking plaintext', async () => {
    const keyring = ring();
    const plain = Buffer.concat([
      Buffer.from('PGDMP secret tenant data '),
      randomBytes(2.5 * 1024 * 1024),
    ]);
    const sealed = await run(encrypt, plain, keyring);
    assert.ok(!sealed.includes(Buffer.from('secret tenant data')));
    assert.deepEqual(await run(decrypt, sealed, keyring), plain);
    assert.deepEqual(
      await run(decrypt, await run(encrypt, Buffer.alloc(0), keyring), keyring),
      Buffer.alloc(0),
    );
  });

  it('detects tampering, truncation and wrong keys', async () => {
    const keyring = ring();
    const sealed = await run(encrypt, randomBytes(3 * 1024 * 1024), keyring);
    const tampered = Buffer.from(sealed);
    tampered[200] ^= 1;
    await assert.rejects(run(decrypt, tampered, keyring), /authentication failed/);
    await assert.rejects(
      run(decrypt, sealed.subarray(0, sealed.length - 1024 * 1024 - 32), keyring),
      /truncated|authentication/,
    );
    await assert.rejects(run(decrypt, sealed, ring()), /authentication failed/);
    await assert.rejects(run(decrypt, sealed, ring('other')), /not configured/);
  });

  it('decrypts with an older key in the ring after rotation', async () => {
    const old = ring('b1');
    const sealed = await run(encrypt, Buffer.from('x'), old);
    const rotated = parseKeyring(
      `b2:${randomBytes(32).toString('hex')},b1:${old.keys.get('b1').toString('hex')}`,
    );
    assert.equal(rotated.primary, 'b2');
    assert.deepEqual(await run(decrypt, sealed, rotated), Buffer.from('x'));
  });
});
