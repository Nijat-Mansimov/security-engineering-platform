/** Error returned by the Forgejo API. Never carries credentials or response bodies with secrets. */
export class ForgejoApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly method: string,
    public readonly path: string,
    /** Short, sanitised message from Forgejo (may be shown to API clients for 4xx). */
    public readonly forgejoMessage: string | null,
  ) {
    super(`Forgejo ${method} ${path} failed with HTTP ${status}`);
    this.name = 'ForgejoApiError';
  }
}

/** Forgejo could not be reached (network error / timeout). */
export class ForgejoUnavailableError extends Error {
  constructor(
    public readonly method: string,
    public readonly path: string,
    cause: unknown,
  ) {
    super(`Forgejo ${method} ${path} unreachable`, { cause });
    this.name = 'ForgejoUnavailableError';
  }
}
