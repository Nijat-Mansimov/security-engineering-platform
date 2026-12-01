import 'reflect-metadata';
import { createJobEnvelope, SystemJobName } from '@sep/shared-types';
import { Job, UnrecoverableError } from 'bullmq';
import type { WorkerConfig } from '../../config/worker-config';
import type { PrismaService } from '../../infrastructure/infrastructure.module';
import { SystemJobHandler } from './system-job.handler';
import { SystemProcessor } from './system.processor';

function makePrisma() {
  const create = jest.fn().mockResolvedValue({
    id: '0d3b2f6e-1c4a-4b8e-9f2d-7a6c5e4b3a21',
    createdAt: new Date('2026-11-21T10:00:00.000Z'),
  });
  return { prisma: { systemCheck: { create } } as unknown as PrismaService, create };
}

describe('SystemJobHandler.ping', () => {
  it('records a system check and returns its id', async () => {
    const { prisma, create } = makePrisma();
    const handler = new SystemJobHandler(prisma);
    const envelope = createJobEnvelope({ correlationId: 'req-9', tenantId: null, payload: {} });

    const result = await handler.ping(envelope, { id: '5', attemptsMade: 0 });

    expect(result).toEqual({
      systemCheckId: '0d3b2f6e-1c4a-4b8e-9f2d-7a6c5e4b3a21',
      processedAt: '2026-11-21T10:00:00.000Z',
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: 'queue.ping',
          status: 'succeeded',
          correlationId: 'req-9',
          details: { jobId: '5', attempt: 1 },
        }),
      }),
    );
  });

  it.each([
    ['null', null],
    ['missing envelope fields', { payload: {} }],
    [
      'wrong version',
      { ...createJobEnvelope({ correlationId: 'x', tenantId: null, payload: {} }), version: 2 },
    ],
  ])('rejects %s as unrecoverable without touching the database', async (_label, data) => {
    const { prisma, create } = makePrisma();
    const handler = new SystemJobHandler(prisma);
    await expect(handler.ping(data, { id: '1', attemptsMade: 0 })).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(create).not.toHaveBeenCalled();
  });
});

describe('SystemProcessor', () => {
  const config = { WORKER_CONCURRENCY: 5 } as WorkerConfig;

  it('routes system.ping jobs to the handler', async () => {
    const handler = {
      ping: jest.fn().mockResolvedValue({ ok: true }),
    } as unknown as SystemJobHandler;
    const processor = new SystemProcessor(handler, config);
    const job = { name: SystemJobName.PING, data: { a: 1 }, id: '3', attemptsMade: 0 } as Job;

    await expect(processor.process(job)).resolves.toEqual({ ok: true });
    expect(handler.ping).toHaveBeenCalledWith({ a: 1 }, { id: '3', attemptsMade: 0 });
  });

  it('rejects unknown job names as unrecoverable', async () => {
    const handler = { ping: jest.fn() } as unknown as SystemJobHandler;
    const processor = new SystemProcessor(handler, config);
    const job = { name: 'system.unknown', data: {}, id: '4', attemptsMade: 0 } as Job;

    await expect(processor.process(job)).rejects.toBeInstanceOf(UnrecoverableError);
    expect(handler.ping).not.toHaveBeenCalled();
  });
});
