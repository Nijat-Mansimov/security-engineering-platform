import { createHmac } from 'node:crypto';
import type { EnvelopeCipher } from '@sep/crypto';
import type { OutboundRequest, SafeHttpClient } from '@sep/integration-sdk';
import { OutboundBlockedError } from '@sep/integration-sdk';
import type { Queue } from 'bullmq';
import type { WorkerConfig } from '../../config/worker-config';
import type { PrismaService } from '../../infrastructure/infrastructure.module';
import { RetryableDeliveryError, WebhookDeliverer } from './webhook-deliverer';

const TENANT = '11111111-1111-4111-8111-111111111111';
const SECRET = 'whsec_' + 'q'.repeat(43);

function setup(
  response: { status: number } | Error,
  subscription: Record<string, unknown> = {},
  failures = 0,
) {
  const deliveryUpdates: Record<string, unknown>[] = [];
  const subscriptionUpdates: Record<string, unknown>[] = [];
  const delivery = {
    id: 'd1',
    tenantId: TENANT,
    eventId: 'e1',
    eventType: 'deployment.succeeded',
    status: 'PENDING',
    payload: { id: 'e1', type: 'deployment.succeeded', data: { deploymentId: 'x' } },
    subscription: {
      id: 's1',
      url: 'https://hooks.example/x',
      status: 'ACTIVE',
      secretCiphertext: 'v1e:…',
      ...subscription,
    },
  };
  const tx = {
    $queryRaw: jest.fn(async () => []),
    webhookDelivery: {
      findFirst: jest.fn(async () => delivery),
      update: jest.fn(
        async ({ data }: { data: Record<string, unknown> }) => (deliveryUpdates.push(data), data),
      ),
    },
    webhookSubscription: {
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        subscriptionUpdates.push(data);
        return { consecutiveFailures: failures + 1 };
      }),
      updateMany: jest.fn(
        async ({ data }: { data: Record<string, unknown> }) => (
          subscriptionUpdates.push(data),
          { count: 1 }
        ),
      ),
    },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  } as unknown as PrismaService;
  const requests: OutboundRequest[] = [];
  const http = {
    request: jest.fn(async (req: OutboundRequest) => {
      requests.push(req);
      if (response instanceof Error) throw response;
      return { status: response.status, headers: {}, body: '' };
    }),
  } as unknown as SafeHttpClient;
  const cipher = { decrypt: jest.fn(async () => SECRET) } as unknown as EnvelopeCipher;
  const config = { WEBHOOK_DISABLE_AFTER_FAILURES: 3 } as WorkerConfig;
  const deliverer = new WebhookDeliverer(prisma, cipher, http, config, {} as Queue);
  return { deliverer, requests, deliveryUpdates, subscriptionUpdates };
}

describe('WebhookDeliverer.deliver', () => {
  it('signs timestamp and exact body; success resets the failure counter', async () => {
    const s = setup({ status: 204 });
    await expect(s.deliverer.deliver(TENANT, 'd1', false, () => 1_700_000_000_000)).resolves.toBe(
      'delivered',
    );
    const req = s.requests[0]!;
    const headers = req.headers!;
    expect(headers['X-SEP-Timestamp']).toBe('1700000000');
    expect(headers['X-SEP-Signature']).toBe(
      `v1=${createHmac('sha256', SECRET).update(`1700000000.${req.body}`).digest('hex')}`,
    );
    expect(headers['X-SEP-Event-Id']).toBe('e1');
    expect(JSON.stringify(req)).not.toContain(SECRET);
    expect(s.deliveryUpdates[0]).toMatchObject({ status: 'SUCCEEDED', responseStatus: 204 });
    expect(s.subscriptionUpdates[0]).toEqual({ consecutiveFailures: 0 });
  });

  it('retries server errors until the last attempt', async () => {
    const s = setup({ status: 503 });
    await expect(s.deliverer.deliver(TENANT, 'd1', false)).rejects.toBeInstanceOf(
      RetryableDeliveryError,
    );
    expect(s.deliveryUpdates[0]).not.toHaveProperty('status');
    const last = setup({ status: 503 });
    await expect(last.deliverer.deliver(TENANT, 'd1', true)).resolves.toBe(
      'failed:webhook.http_503',
    );
    expect(last.deliveryUpdates[0]).toMatchObject({ status: 'FAILED' });
  });

  it('does not retry client errors or blocked destinations', async () => {
    const s = setup({ status: 404 });
    await expect(s.deliverer.deliver(TENANT, 'd1', false)).resolves.toBe('failed:webhook.http_404');
    const blocked = setup(new OutboundBlockedError('outbound.destination_blocked', 'blocked'));
    await expect(blocked.deliverer.deliver(TENANT, 'd1', false)).resolves.toBe(
      'failed:outbound.destination_blocked',
    );
  });

  it('disables a subscription after too many consecutive failures', async () => {
    const s = setup({ status: 500 }, {}, 2);
    await s.deliverer.deliver(TENANT, 'd1', true);
    expect(s.subscriptionUpdates).toContainEqual({
      status: 'DISABLED',
      disabledReason: 'too_many_failures',
    });
  });

  it('skips disabled subscriptions without calling out', async () => {
    const s = setup({ status: 200 }, { status: 'DISABLED' });
    await expect(s.deliverer.deliver(TENANT, 'd1', false)).resolves.toBe('failed:disabled');
    expect(s.requests).toHaveLength(0);
  });
});
