import { ArgumentsHost, Catch, ExceptionFilter, Logger } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { captureError } from '@sep/observability';
import { toErrorResponse } from './error-response';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();

    const { status, body } = toErrorResponse(exception, request.id);
    if (status >= 500) {
      this.logger.error(
        { err: exception, requestId: request.id, status },
        'Request failed with server error',
      );
      // Only unexpected errors; the event carries method + route template only.
      captureError(exception, {
        route: request.routeOptions?.url ?? 'unmatched',
        requestId: request.id,
      });
    }
    if (status === 401) void reply.header('www-authenticate', 'Bearer');
    void reply.status(status).header('content-type', 'application/json').send(body);
  }
}
