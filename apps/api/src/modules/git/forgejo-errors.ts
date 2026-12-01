import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ForgejoApiError, ForgejoUnavailableError } from '@sep/forgejo';
import { ErrorCode } from '@sep/shared-types';

/** Removes internal Forgejo account names from messages shown to clients. */
const scrub = (message: string | null) =>
  message ? message.replace(/u-[0-9a-f]{32}/g, '[user]').slice(0, 200) : null;

export function toHttpError(error: unknown): unknown {
  if (
    error instanceof ForgejoUnavailableError ||
    (error instanceof ForgejoApiError && error.status >= 500)
  ) {
    return new HttpException(
      { code: ErrorCode.GIT_BACKEND_UNAVAILABLE, message: 'Git service unavailable' },
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
  if (error instanceof ForgejoApiError) {
    const message = scrub(error.forgejoMessage);
    switch (error.status) {
      case 404:
        return new NotFoundException();
      case 401:
      case 403:
        return new ForbiddenException();
      case 409:
        return new ConflictException({ code: ErrorCode.CONFLICT, message: message ?? 'Conflict' });
      default:
        return new UnprocessableEntityException({
          code: ErrorCode.UNPROCESSABLE,
          message: message ?? 'Request rejected by the Git service',
        });
    }
  }
  return error;
}

/** Runs a Forgejo call and maps its failures to platform HTTP errors. */
export async function forgejoCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw toHttpError(error);
  }
}
