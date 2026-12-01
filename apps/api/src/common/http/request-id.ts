import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { FastifyInstance } from 'fastify';

export const REQUEST_ID_HEADER = 'x-request-id';

/** Conservative charset/length so client-provided IDs are safe to log and echo. */
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export function resolveRequestId(incoming: unknown): string {
  return typeof incoming === 'string' && REQUEST_ID_PATTERN.test(incoming)
    ? incoming
    : randomUUID();
}

/**
 * Fastify `genReqId`. Also stores the id on the raw request so the pino-http
 * middleware logs the same correlation id that Fastify and the error filter use.
 */
export function genReqId(req: IncomingMessage): string {
  const id = resolveRequestId(req.headers[REQUEST_ID_HEADER]);
  (req as IncomingMessage & { id?: string }).id = id;
  return id;
}

export function registerRequestIdHook(instance: FastifyInstance): void {
  instance.addHook('onSend', async (request, reply, payload) => {
    void reply.header(REQUEST_ID_HEADER, request.id);
    return payload;
  });
}
