/**
 * Adapter failures are reported with stable codes; messages never contain
 * credentials or vendor response bodies.
 */
export const AdapterErrorCode = {
  AUTH_FAILED: 'integration.auth_failed',
  NOT_FOUND: 'integration.not_found',
  RATE_LIMITED: 'integration.rate_limited',
  UNAVAILABLE: 'integration.unavailable',
  INVALID_RESPONSE: 'integration.invalid_response',
  REQUEST_REJECTED: 'integration.request_rejected',
  RULE_INVALID: 'integration.rule_invalid',
  CAPABILITY_MISSING: 'integration.capability_missing',
  CREDENTIAL_MISSING: 'integration.credential_missing',
  CONFIG_INVALID: 'integration.config_invalid',
  DIALECT_UNSUPPORTED: 'integration.dialect_unsupported',
} as const;
export type AdapterErrorCode = (typeof AdapterErrorCode)[keyof typeof AdapterErrorCode];

export class AdapterError extends Error {
  constructor(
    readonly code: AdapterErrorCode | string,
    message: string,
    readonly retryable = false,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'AdapterError';
  }
}

/** Maps a vendor HTTP status to an adapter error. */
export function errorForStatus(status: number, operation: string): AdapterError {
  if (status === 401 || status === 403) {
    return new AdapterError(
      AdapterErrorCode.AUTH_FAILED,
      `${operation}: authentication failed`,
      false,
      status,
    );
  }
  if (status === 404) {
    return new AdapterError(AdapterErrorCode.NOT_FOUND, `${operation}: not found`, false, status);
  }
  if (status === 429) {
    return new AdapterError(
      AdapterErrorCode.RATE_LIMITED,
      `${operation}: rate limited`,
      true,
      status,
    );
  }
  if (status >= 500) {
    return new AdapterError(
      AdapterErrorCode.UNAVAILABLE,
      `${operation}: vendor error ${status}`,
      true,
      status,
    );
  }
  if (status >= 300 && status < 400) {
    return new AdapterError(
      AdapterErrorCode.REQUEST_REJECTED,
      `${operation}: redirect (${status}) not followed`,
      false,
      status,
    );
  }
  return new AdapterError(
    AdapterErrorCode.REQUEST_REJECTED,
    `${operation}: rejected (${status})`,
    false,
    status,
  );
}
