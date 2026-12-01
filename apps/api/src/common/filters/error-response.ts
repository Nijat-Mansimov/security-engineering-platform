import { HttpException, HttpStatus } from '@nestjs/common';
import { Prisma } from '@sep/database';
import { ErrorCode, type ErrorDetail, type ErrorResponse } from '@sep/shared-types';

const STATUS_TO_CODE: Record<number, ErrorCode> = {
  [HttpStatus.BAD_REQUEST]: ErrorCode.BAD_REQUEST,
  [HttpStatus.UNAUTHORIZED]: ErrorCode.UNAUTHENTICATED,
  [HttpStatus.FORBIDDEN]: ErrorCode.FORBIDDEN,
  [HttpStatus.NOT_FOUND]: ErrorCode.NOT_FOUND,
  [HttpStatus.CONFLICT]: ErrorCode.CONFLICT,
  [HttpStatus.PAYLOAD_TOO_LARGE]: ErrorCode.PAYLOAD_TOO_LARGE,
  [HttpStatus.TOO_MANY_REQUESTS]: ErrorCode.RATE_LIMITED,
  [HttpStatus.UNPROCESSABLE_ENTITY]: ErrorCode.UNPROCESSABLE,
  [HttpStatus.SERVICE_UNAVAILABLE]: ErrorCode.SERVICE_UNAVAILABLE,
};

const GENERIC_MESSAGES: Record<number, string> = {
  [HttpStatus.BAD_REQUEST]: 'Bad request',
  [HttpStatus.UNAUTHORIZED]: 'Authentication required',
  [HttpStatus.FORBIDDEN]: 'Forbidden',
  [HttpStatus.NOT_FOUND]: 'Resource not found',
  [HttpStatus.PAYLOAD_TOO_LARGE]: 'Payload too large',
  [HttpStatus.UNSUPPORTED_MEDIA_TYPE]: 'Unsupported media type',
  [HttpStatus.TOO_MANY_REQUESTS]: 'Too many requests',
};

const PRISMA_ERRORS: Record<string, { status: number; code: string; message: string }> = {
  P2002: {
    status: HttpStatus.CONFLICT,
    code: ErrorCode.CONFLICT,
    message: 'Resource already exists',
  },
  P2003: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    code: ErrorCode.UNPROCESSABLE,
    message: 'Referenced resource does not exist',
  },
  P2025: { status: HttpStatus.NOT_FOUND, code: ErrorCode.NOT_FOUND, message: 'Resource not found' },
};

function codeForStatus(status: number): string {
  return (
    STATUS_TO_CODE[status] ?? (status >= 500 ? ErrorCode.INTERNAL_ERROR : ErrorCode.BAD_REQUEST)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function fromHttpException(exception: HttpException): {
  status: number;
  code: string;
  message: string;
  details?: ErrorDetail[];
} {
  const status = exception.getStatus();
  const response = exception.getResponse();

  if (isRecord(response)) {
    // class-validator via ValidationPipe: { message: string[] }
    if (Array.isArray(response.message)) {
      return {
        status,
        code: ErrorCode.VALIDATION_FAILED,
        message: 'Request validation failed',
        details: response.message.map((m) => ({ message: String(m) })),
      };
    }
    const code = typeof response.code === 'string' ? response.code : codeForStatus(status);
    const message = typeof response.message === 'string' ? response.message : exception.message;
    // Structured details set by services (e.g. the entitlement key of a quota error).
    const details = Array.isArray(response.details)
      ? response.details
          .filter(isRecord)
          .slice(0, 20)
          .map((d) => ({
            ...(typeof d.field === 'string' ? { field: d.field.slice(0, 200) } : {}),
            message: String(d.message ?? '').slice(0, 500),
          }))
      : undefined;
    return { status, code, message, ...(details?.length ? { details } : {}) };
  }
  return { status, code: codeForStatus(status), message: exception.message };
}

/**
 * Maps any thrown value to the platform's standard error envelope.
 * 5xx responses never expose internal error messages.
 */
export function toErrorResponse(
  exception: unknown,
  requestId: string,
): { status: number; body: ErrorResponse } {
  let status: number = HttpStatus.INTERNAL_SERVER_ERROR;
  let code: string = ErrorCode.INTERNAL_ERROR;
  let message = 'Internal server error';
  let details: ErrorDetail[] | undefined;

  if (exception instanceof HttpException) {
    ({ status, code, message, details } = fromHttpException(exception));
  } else if (
    exception instanceof Prisma.PrismaClientKnownRequestError &&
    exception.code in PRISMA_ERRORS
  ) {
    // Constraint violations that services did not map explicitly. Messages are
    // generic: Prisma messages contain schema details.
    ({ status, code, message } = PRISMA_ERRORS[exception.code]!);
  } else if (
    isRecord(exception) &&
    typeof exception.statusCode === 'number' &&
    exception.statusCode >= 400 &&
    exception.statusCode < 500
  ) {
    // Fastify framework errors (malformed JSON, body too large, ...). Their
    // messages can echo client input, so only a generic message is returned.
    status = exception.statusCode;
    code = codeForStatus(status);
    message = GENERIC_MESSAGES[status] ?? 'Bad request';
  }

  if (status >= 500 && code === ErrorCode.INTERNAL_ERROR) {
    message = 'Internal server error';
  }

  return {
    status,
    body: { error: { code, message, requestId, ...(details ? { details } : {}) } },
  };
}
