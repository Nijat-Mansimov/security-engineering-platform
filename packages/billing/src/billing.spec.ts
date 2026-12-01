import {
  BillingSignatureError,
  ManualBillingProvider,
  SignedWebhookBillingProvider,
} from './index';

const SECRET = 'billing-' + 'b'.repeat(40);
const provider = new SignedWebhookBillingProvider(
  SECRET,
  'https://billing.example/checkout?ref={reference}&plan={plan}',
);
const event = (extra = {}) =>
  JSON.stringify({
    schema: 'sep.billing/v1',
    id: 'evt_1',
    type: 'subscription.activated',
    subscriptionRef: 'sub_x',
    planKey: 'team',
    periodEnd: '2026-12-21T00:00:00.000Z',
    occurredAt: '2026-11-21T00:00:00.000Z',
    ...extra,
  });

describe('SignedWebhookBillingProvider', () => {
  const now = new Date(1_800_000_000_000);
  const ts = 1_800_000_000;

  it('accepts correctly signed, fresh events', () => {
    const body = event();
    const parsed = provider.parseWebhook(
      {
        'x-sep-billing-timestamp': String(ts),
        'x-sep-billing-signature': SignedWebhookBillingProvider.sign(SECRET, ts, body),
      },
      Buffer.from(body),
      now,
    );
    expect(parsed).toMatchObject({ id: 'evt_1', type: 'subscription.activated', planKey: 'team' });
  });

  it('rejects bad signatures, stale timestamps and malformed events', () => {
    const body = event();
    const sig = SignedWebhookBillingProvider.sign(SECRET, ts, body);
    expect(() =>
      provider.parseWebhook(
        { 'x-sep-billing-timestamp': String(ts), 'x-sep-billing-signature': sig },
        Buffer.from(event({ planKey: 'enterprise' })),
        now,
      ),
    ).toThrow(BillingSignatureError);
    expect(() =>
      provider.parseWebhook(
        { 'x-sep-billing-timestamp': String(ts - 1000), 'x-sep-billing-signature': sig },
        Buffer.from(body),
        now,
      ),
    ).toThrow(BillingSignatureError);
    const bad = event({ extra: 1 });
    expect(() =>
      provider.parseWebhook(
        {
          'x-sep-billing-timestamp': String(ts),
          'x-sep-billing-signature': SignedWebhookBillingProvider.sign(SECRET, ts, bad),
        },
        Buffer.from(bad),
        now,
      ),
    ).toThrow(BillingSignatureError);
  });

  it('builds checkout URLs from the template', async () => {
    await expect(
      provider.checkout({
        tenantId: 't',
        subscriptionId: 's1',
        planKey: 'team',
        requestedByUserId: 'u',
      }),
    ).resolves.toEqual({
      kind: 'redirect',
      url: 'https://billing.example/checkout?ref=sub_s1&plan=team',
      reference: 'sub_s1',
    });
  });

  it('validates its configuration; the manual provider never accepts webhooks', async () => {
    expect(() => new SignedWebhookBillingProvider('short', 'https://x/{reference}')).toThrow();
    expect(() => new SignedWebhookBillingProvider(SECRET, 'http://x/{reference}')).toThrow();
    await expect(new ManualBillingProvider().checkout()).resolves.toEqual({
      kind: 'pending_approval',
    });
    expect(() => new ManualBillingProvider().parseWebhook()).toThrow(BillingSignatureError);
  });
});
