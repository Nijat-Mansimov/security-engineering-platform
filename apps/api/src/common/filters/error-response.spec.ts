import { BadRequestException, HttpException, HttpStatus, NotFoundException } from '@nestjs/common';
import { toErrorResponse } from './error-response';

describe('toErrorResponse', () => {
  it('maps validation errors to VALIDATION_FAILED with details', () => {
    const { status, body } = toErrorResponse(
      new BadRequestException({ message: ['name must be a string'], error: 'Bad Request' }),
      'r1',
    );
    expect(status).toBe(400);
    expect(body.error).toEqual({
      code: 'VALIDATION_FAILED',
      message: 'Request validation failed',
      requestId: 'r1',
      details: [{ message: 'name must be a string' }],
    });
  });

  it('maps standard HttpExceptions to status-derived codes', () => {
    const { status, body } = toErrorResponse(new NotFoundException(), 'r2');
    expect(status).toBe(404);
    expect(body.error.code).toBe('NOT_FOUND');
  });

  it('preserves explicit error codes', () => {
    const { status, body } = toErrorResponse(
      new HttpException({ code: 'JOB_TIMEOUT', message: 'late' }, HttpStatus.GATEWAY_TIMEOUT),
      'r3',
    );
    expect(status).toBe(504);
    expect(body.error).toMatchObject({ code: 'JOB_TIMEOUT', message: 'late' });
  });

  it('never exposes messages of unexpected errors', () => {
    const { status, body } = toErrorResponse(new Error('db password=hunter2'), 'r4');
    expect(status).toBe(500);
    expect(body.error).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
      requestId: 'r4',
    });
  });

  it('maps framework client errors generically', () => {
    const fastifyError = Object.assign(new Error('Body is too large: <payload>'), {
      statusCode: 413,
    });
    const { status, body } = toErrorResponse(fastifyError, 'r5');
    expect(status).toBe(413);
    expect(body.error).toMatchObject({ code: 'PAYLOAD_TOO_LARGE', message: 'Payload too large' });
  });
});
