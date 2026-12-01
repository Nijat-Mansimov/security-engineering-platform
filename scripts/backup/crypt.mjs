#!/usr/bin/env node
// Client-side backup encryption (ADR-0021): AES-256-GCM in independent chunks
// so encryption and decryption stream with constant memory.
//
//   node crypt.mjs encrypt  < plain  > file.sepb     (key: BACKUP_ENCRYPTION_KEY="<id>:<64 hex>")
//   node crypt.mjs decrypt  < file.sepb > plain      (key ring: "<id>:<hex>[,<id>:<hex>…]")
//   node crypt.mjs sign <manifest.json>              (prints HMAC-SHA256 of the manifest)
//
// Format: "SEPB1\n" + key id + "\n" + chunk*, chunk = u32 length | 12-byte nonce |
// ciphertext | 16-byte tag; the AAD of each chunk binds key id, chunk index and
// a final-chunk flag, so truncation, reordering and key swaps are detected.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const MAGIC = 'SEPB1';
const CHUNK = 1024 * 1024;

export function parseKeyring(value) {
  const keys = new Map();
  let primary = null;
  for (const entry of (value ?? '')
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean)) {
    const match = /^([A-Za-z0-9_-]{1,32}):([0-9a-fA-F]{64})$/.exec(entry);
    if (!match) throw new Error('BACKUP_ENCRYPTION_KEY entries must look like "<id>:<64 hex>"');
    keys.set(match[1], Buffer.from(match[2], 'hex'));
    primary ??= match[1];
  }
  if (!primary) throw new Error('BACKUP_ENCRYPTION_KEY is not set');
  return { primary, keys };
}

const aad = (keyId, index, last) => Buffer.from(`${MAGIC}|${keyId}|${index}|${last ? 1 : 0}`);

function sealChunk(key, keyId, index, last, plain) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad(keyId, index, last));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length + (last ? 0x80000000 : 0));
  return Buffer.concat([length, nonce, body, cipher.getAuthTag()]);
}

export async function encrypt(input, output, keyring) {
  const key = keyring.keys.get(keyring.primary);
  output.write(`${MAGIC}\n${keyring.primary}\n`);
  let index = 0;
  let pending = Buffer.alloc(0);
  for await (const data of input) {
    pending = Buffer.concat([pending, data]);
    while (pending.length > CHUNK) {
      output.write(sealChunk(key, keyring.primary, index++, false, pending.subarray(0, CHUNK)));
      pending = pending.subarray(CHUNK);
    }
  }
  output.write(sealChunk(key, keyring.primary, index, true, pending));
}

export async function decrypt(input, output, keyring) {
  let buffer = Buffer.alloc(0);
  let header = null;
  let index = 0;
  let finished = false;
  const consume = () => {
    if (!header) {
      const end = buffer.indexOf('\n', buffer.indexOf('\n') + 1);
      if (end < 0) return false;
      const [magic, keyId] = buffer.subarray(0, end).toString('utf8').split('\n');
      if (magic !== MAGIC) throw new Error('not a SEP backup file');
      const key = keyring.keys.get(keyId);
      if (!key) throw new Error(`backup key ${keyId} is not configured`);
      header = { keyId, key };
      buffer = buffer.subarray(end + 1);
    }
    if (buffer.length < 4) return false;
    const raw = buffer.readUInt32BE(0);
    const last = (raw & 0x80000000) !== 0;
    const length = raw & 0x7fffffff;
    if (buffer.length < 4 + 12 + length + 16) return false;
    if (finished) throw new Error('data after the final chunk');
    const nonce = buffer.subarray(4, 16);
    const body = buffer.subarray(16, 16 + length);
    const tag = buffer.subarray(16 + length, 32 + length);
    const decipher = createDecipheriv('aes-256-gcm', header.key, nonce);
    decipher.setAAD(aad(header.keyId, index++, last));
    decipher.setAuthTag(tag);
    try {
      output.write(Buffer.concat([decipher.update(body), decipher.final()]));
    } catch {
      throw new Error('backup authentication failed (wrong key or tampered/truncated file)');
    }
    finished = last;
    buffer = buffer.subarray(32 + length);
    return true;
  };
  for await (const data of input) {
    buffer = Buffer.concat([buffer, data]);
    while (consume());
  }
  while (consume());
  if (!finished || buffer.length) throw new Error('backup is truncated');
}

export function signManifest(path, keyring) {
  return createHmac('sha256', keyring.keys.get(keyring.primary))
    .update(readFileSync(path))
    .digest('hex');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [command, file] = process.argv.slice(2);
  try {
    const keyring = parseKeyring(process.env.BACKUP_ENCRYPTION_KEY);
    if (command === 'encrypt') await encrypt(process.stdin, process.stdout, keyring);
    else if (command === 'decrypt') await decrypt(process.stdin, process.stdout, keyring);
    else if (command === 'sign') process.stdout.write(`${signManifest(file, keyring)}\n`);
    else throw new Error('usage: crypt.mjs encrypt|decrypt|sign <file>');
  } catch (error) {
    process.stderr.write(`backup crypt: ${error.message}\n`);
    process.exit(1);
  }
}
