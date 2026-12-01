import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { isBlockedAddress } from './ip-policy';

export interface OutboundRequest {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  url: string;
  headers?: Record<string, string>;
  body?: string;
  /** Extra trusted CA (PEM) for vendor endpoints with private PKI. */
  caCertificate?: string;
}

export interface OutboundResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** What adapters and webhook delivery use; tests substitute a fake. */
export interface HttpTransport {
  request(request: OutboundRequest): Promise<OutboundResponse>;
}

export interface OutboundPolicy {
  /** Allow plain HTTP (local development only). */
  allowHttp: boolean;
  /** Exact host names allowed to resolve to private addresses (local development/tests only). */
  allowedPrivateHosts: readonly string[];
  connectTimeoutMs: number;
  timeoutMs: number;
  maxResponseBytes: number;
}

export const DEFAULT_OUTBOUND_POLICY: OutboundPolicy = {
  allowHttp: false,
  allowedPrivateHosts: [],
  connectTimeoutMs: 5_000,
  timeoutMs: 20_000,
  maxResponseBytes: 2 * 1024 * 1024,
};

export class OutboundBlockedError extends Error {
  constructor(
    readonly code:
      | 'outbound.url_invalid'
      | 'outbound.scheme_not_allowed'
      | 'outbound.destination_blocked'
      | 'outbound.dns_failed',
    message: string,
  ) {
    super(message);
    this.name = 'OutboundBlockedError';
  }
}

export class OutboundRequestError extends Error {
  constructor(
    readonly code:
      | 'outbound.timeout'
      | 'outbound.connection_failed'
      | 'outbound.response_too_large'
      | 'outbound.tls_failed',
    message: string,
  ) {
    super(message);
    this.name = 'OutboundRequestError';
  }
}

type Resolver = (hostname: string) => Promise<LookupAddress[]>;

const defaultResolver: Resolver = (hostname) =>
  new Promise((resolve, reject) =>
    dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) =>
      error ? reject(error) : resolve(addresses),
    ),
  );

const FORBIDDEN_HEADERS = new Set([
  'host',
  'connection',
  'transfer-encoding',
  'content-length',
  'proxy-authorization',
]);
const HEADER_NAME_RE = /^[A-Za-z0-9-]{1,64}$/;

export interface ResolvedDestination {
  url: URL;
  address: string;
  family: 4 | 6;
}

/**
 * Outbound HTTP for customer-supplied destinations (ADR-0015, SSRF):
 * scheme allowlist, no URL credentials, every resolved address checked, the
 * connection pinned to the checked address (no DNS rebinding), no redirects,
 * timeouts and a response size cap.
 */
export class SafeHttpClient implements HttpTransport {
  private readonly policy: OutboundPolicy;
  private readonly allowedPrivate: Set<string>;

  constructor(
    policy: Partial<OutboundPolicy> = {},
    private readonly resolver: Resolver = defaultResolver,
  ) {
    this.policy = { ...DEFAULT_OUTBOUND_POLICY, ...policy };
    this.allowedPrivate = new Set(this.policy.allowedPrivateHosts.map((h) => h.toLowerCase()));
  }

  /** Validates a URL and resolves it to a permitted address (also used at configuration time). */
  async resolve(rawUrl: string): Promise<ResolvedDestination> {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new OutboundBlockedError('outbound.url_invalid', 'URL is not valid');
    }
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && this.policy.allowHttp)) {
      throw new OutboundBlockedError('outbound.scheme_not_allowed', 'Only HTTPS URLs are allowed');
    }
    if (url.username || url.password) {
      throw new OutboundBlockedError('outbound.url_invalid', 'URLs must not contain credentials');
    }
    const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!hostname) throw new OutboundBlockedError('outbound.url_invalid', 'URL has no host');
    const privateAllowed = this.allowedPrivate.has(hostname);

    let addresses: LookupAddress[];
    if (isIP(hostname)) {
      addresses = [{ address: hostname, family: isIP(hostname) as 4 | 6 }];
    } else {
      try {
        addresses = await this.resolver(hostname);
      } catch {
        throw new OutboundBlockedError('outbound.dns_failed', 'Host name could not be resolved');
      }
    }
    if (addresses.length === 0) {
      throw new OutboundBlockedError('outbound.dns_failed', 'Host name could not be resolved');
    }
    if (!privateAllowed && addresses.some((a) => isBlockedAddress(a.address))) {
      throw new OutboundBlockedError(
        'outbound.destination_blocked',
        'Destination resolves to a private or reserved address',
      );
    }
    const chosen = addresses[0]!;
    return { url, address: chosen.address, family: chosen.family === 6 ? 6 : 4 };
  }

  async request(request: OutboundRequest): Promise<OutboundResponse> {
    const destination = await this.resolve(request.url);
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers ?? {})) {
      if (!HEADER_NAME_RE.test(name) || FORBIDDEN_HEADERS.has(name.toLowerCase())) {
        throw new OutboundBlockedError('outbound.url_invalid', `Header ${name} is not allowed`);
      }
      if (/[\r\n]/.test(value)) {
        throw new OutboundBlockedError(
          'outbound.url_invalid',
          `Header ${name} has an invalid value`,
        );
      }
      headers[name] = value;
    }
    const body = request.body === undefined ? undefined : Buffer.from(request.body, 'utf8');
    if (body) headers['Content-Length'] = String(body.length);

    // Pin the connection to the address that passed the checks.
    const pinned: LookupFunction = (_hostname, options, callback) => {
      if (options && (options as { all?: boolean }).all) {
        (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, [
          { address: destination.address, family: destination.family },
        ]);
      } else {
        callback(null, destination.address, destination.family);
      }
    };

    const isHttps = destination.url.protocol === 'https:';
    const send = isHttps ? httpsRequest : httpRequest;
    return new Promise<OutboundResponse>((resolve, reject) => {
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        req.destroy();
        reject(error);
      };
      const timer = setTimeout(
        () => fail(new OutboundRequestError('outbound.timeout', 'Request timed out')),
        this.policy.timeoutMs,
      );
      const req = send(
        destination.url,
        {
          method: request.method,
          headers,
          lookup: pinned,
          timeout: this.policy.connectTimeoutMs,
          agent: false,
          ...(isHttps
            ? {
                minVersion: 'TLSv1.2' as const,
                ...(request.caCertificate ? { ca: request.caCertificate } : {}),
              }
            : {}),
        },
        (res: IncomingMessage) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > this.policy.maxResponseBytes) {
              fail(new OutboundRequestError('outbound.response_too_large', 'Response too large'));
              return;
            }
            chunks.push(chunk);
          });
          res.on('error', () =>
            fail(new OutboundRequestError('outbound.connection_failed', 'Connection failed')),
          );
          res.on('end', () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            const responseHeaders: Record<string, string> = {};
            for (const [name, value] of Object.entries(res.headers)) {
              if (typeof value === 'string') responseHeaders[name] = value;
            }
            resolve({
              status: res.statusCode ?? 0,
              headers: responseHeaders,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
        },
      );
      req.on('timeout', () =>
        fail(new OutboundRequestError('outbound.timeout', 'Connection timed out')),
      );
      req.on('error', (error: NodeJS.ErrnoException) => {
        const tls = typeof error.code === 'string' && /CERT|SSL|TLS|SELF_SIGNED/.test(error.code);
        fail(
          new OutboundRequestError(
            tls ? 'outbound.tls_failed' : 'outbound.connection_failed',
            tls ? 'TLS verification failed' : 'Connection failed',
          ),
        );
      });
      if (body) req.write(body);
      req.end();
    });
  }
}

/** Parses `OUTBOUND_ALLOWED_PRIVATE_HOSTS`-style comma lists. */
export function parseHostList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter((h) => /^[a-z0-9.-]{1,253}$/.test(h));
}
