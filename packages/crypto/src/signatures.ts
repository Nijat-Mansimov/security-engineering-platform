import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Outbound webhook signatures (ADR-0015):
 *   X-SEP-Timestamp: <unix seconds>
 *   X-SEP-Signature: v1=<hex HMAC-SHA256(secret, "<timestamp>.<body>")>
 * Receivers verify the signature and reject timestamps outside their
 * tolerance and event ids they have already processed (replay protection).
 */
export function signWebhookPayload(secret: string, timestamp: number, body: string): string {
  return `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`, 'utf8').digest('hex')}`;
}

export function verifyWebhookSignature(
  secret: string,
  timestamp: number,
  body: string,
  signature: string,
  options: { toleranceSeconds?: number; now?: number } = {},
): boolean {
  const tolerance = options.toleranceSeconds ?? 300;
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (!Number.isInteger(timestamp) || Math.abs(now - timestamp) > tolerance) return false;
  const match = /^v1=([0-9a-f]{64})$/.exec(signature);
  if (!match?.[1]) return false;
  const expected = Buffer.from(signWebhookPayload(secret, timestamp, body).slice(3), 'hex');
  return timingSafeEqual(expected, Buffer.from(match[1], 'hex'));
}
