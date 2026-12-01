import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/**
 * Payment-provider module (ADR-0017). The platform talks to billing only
 * through this interface; plan composition and entitlements never depend on
 * the provider.
 */
export interface CheckoutRequest {
  tenantId: string;
  subscriptionId: string;
  planKey: string;
  requestedByUserId: string;
}

export type CheckoutResult =
  { kind: 'pending_approval' } | { kind: 'redirect'; url: string; reference: string };

/** Normalised provider event. */
export interface BillingEvent {
  id: string;
  type:
    | 'subscription.activated'
    | 'subscription.renewed'
    | 'subscription.payment_failed'
    | 'subscription.canceled';
  subscriptionRef: string;
  /** For activations: the plan bought (platform plan key). */
  planKey: string | null;
  periodEnd: Date | null;
  occurredAt: Date;
}

export class BillingSignatureError extends Error {
  constructor(message = 'Invalid billing webhook signature') {
    super(message);
    this.name = 'BillingSignatureError';
  }
}

export interface BillingProvider {
  readonly key: string;
  /** Starts a plan change (checkout or contract request). */
  checkout(request: CheckoutRequest): Promise<CheckoutResult>;
  /** Verifies and parses an inbound webhook (raw body!). */
  parseWebhook(
    headers: Record<string, string | undefined>,
    rawBody: Buffer,
    now?: Date,
  ): BillingEvent;
}

/**
 * Contract / invoice billing: plan changes are requests that a platform
 * operator activates (`POST /platform/tenants/{id}/subscription`). No
 * webhooks.
 */
export class ManualBillingProvider implements BillingProvider {
  readonly key = 'manual';

  async checkout(): Promise<CheckoutResult> {
    return { kind: 'pending_approval' };
  }

  parseWebhook(): BillingEvent {
    throw new BillingSignatureError('The manual provider does not accept webhooks');
  }
}

const eventSchema = z
  .object({
    schema: z.literal('sep.billing/v1'),
    id: z.string().regex(/^[A-Za-z0-9_.:-]{1,255}$/),
    type: z.enum([
      'subscription.activated',
      'subscription.renewed',
      'subscription.payment_failed',
      'subscription.canceled',
    ]),
    subscriptionRef: z.string().regex(/^[A-Za-z0-9_.:-]{1,255}$/),
    planKey: z
      .string()
      .regex(/^[a-z][a-z0-9-]{1,63}$/)
      .nullable()
      .default(null),
    periodEnd: z.iso.datetime().nullable().default(null),
    occurredAt: z.iso.datetime(),
  })
  .strict();

/**
 * Generic HMAC-signed event format `sep.billing/v1` for a billing bridge in
 * front of a card processor. Headers: `X-SEP-Billing-Timestamp` (unix
 * seconds), `X-SEP-Billing-Signature: v1=<hex HMAC-SHA256(secret, ts.body)>`.
 * The checkout URL is built from a configured template with the subscription
 * id as reference.
 */
export class SignedWebhookBillingProvider implements BillingProvider {
  readonly key = 'signed-webhook';

  constructor(
    private readonly secret: string,
    private readonly checkoutUrlTemplate: string,
    private readonly toleranceSeconds = 300,
  ) {
    if (secret.length < 32)
      throw new Error('billing webhook secret must be at least 32 characters');
    if (
      !checkoutUrlTemplate.startsWith('https://') ||
      !checkoutUrlTemplate.includes('{reference}')
    ) {
      throw new Error('checkout URL template must be https and contain {reference}');
    }
  }

  async checkout(request: CheckoutRequest): Promise<CheckoutResult> {
    const reference = `sub_${request.subscriptionId}`;
    const url = this.checkoutUrlTemplate
      .replace('{reference}', encodeURIComponent(reference))
      .replace('{plan}', encodeURIComponent(request.planKey));
    return { kind: 'redirect', url, reference };
  }

  static sign(secret: string, timestamp: number, body: string): string {
    return `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
  }

  parseWebhook(
    headers: Record<string, string | undefined>,
    rawBody: Buffer,
    now = new Date(),
  ): BillingEvent {
    const timestamp = Number(headers['x-sep-billing-timestamp']);
    const signature = headers['x-sep-billing-signature'] ?? '';
    if (
      !Number.isInteger(timestamp) ||
      Math.abs(now.getTime() / 1000 - timestamp) > this.toleranceSeconds
    ) {
      throw new BillingSignatureError('Stale or missing billing webhook timestamp');
    }
    const expected = Buffer.from(
      SignedWebhookBillingProvider.sign(this.secret, timestamp, rawBody.toString('utf8')),
    );
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given))
      throw new BillingSignatureError();
    let parsed: z.infer<typeof eventSchema>;
    try {
      parsed = eventSchema.parse(JSON.parse(rawBody.toString('utf8')));
    } catch {
      throw new BillingSignatureError('Malformed billing event');
    }
    return {
      id: parsed.id,
      type: parsed.type,
      subscriptionRef: parsed.subscriptionRef,
      planKey: parsed.planKey,
      periodEnd: parsed.periodEnd ? new Date(parsed.periodEnd) : null,
      occurredAt: new Date(parsed.occurredAt),
    };
  }
}
