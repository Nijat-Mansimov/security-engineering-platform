import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { HttpException, Injectable, Logger } from '@nestjs/common';
import { Permission } from '@sep/shared-types';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { RateLimiterService } from '../../common/rate-limit/rate-limiter.service';
import { REQUEST_ID_HEADER } from '../../common/http/request-id';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import { GitCredentialsService, type GitTokenPrincipal } from './git-credentials.service';
import { GitInfrastructureService } from './git-infrastructure.service';

/**
 * Git smart-HTTP gateway (ADR-0012): the only HTTP path from users to Forgejo.
 *
 *   /git/{owner}/{repo}(.git)/info/refs?service=git-upload-pack|git-receive-pack   GET
 *   /git/{owner}/{repo}(.git)/git-upload-pack                                     POST
 *   /git/{owner}/{repo}(.git)/git-receive-pack                                    POST
 *
 * Everything else is 404 — Forgejo's web UI and API are never reachable.
 * Authentication: HTTP Basic with a platform git token as password. The
 * request is authorized against platform RBAC, then forwarded as the user's own
 * Forgejo account so Forgejo enforces collaborator permissions and branch
 * protection as a second, independent control.
 */
const PATH_PATTERN =
  /^\/git\/([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/([A-Za-z0-9._-]{1,104})\/(info\/refs|git-upload-pack|git-receive-pack)$/;
const SERVICES = new Set(['git-upload-pack', 'git-receive-pack']);
/** Request headers forwarded to Forgejo (everything else, incl. client auth, is dropped). */
const FORWARD_REQUEST_HEADERS = [
  'content-type',
  'content-encoding',
  'content-length',
  'accept',
  'accept-encoding',
  'git-protocol',
  'user-agent',
  'transfer-encoding',
];
const FORWARD_RESPONSE_HEADERS = [
  'content-type',
  'content-encoding',
  'content-length',
  'cache-control',
  'expires',
  'pragma',
  'transfer-encoding',
];

interface ParsedGitRequest {
  owner: string;
  repo: string;
  endpoint: string;
  service: string;
  write: boolean;
}

export function parseGitRequest(method: string, rawUrl: string): ParsedGitRequest | null {
  const url = new URL(rawUrl, 'http://gateway.invalid');
  const match = PATH_PATTERN.exec(url.pathname);
  if (!match) return null;
  const [, owner, repoWithSuffix, endpoint] = match as unknown as [string, string, string, string];
  const repo = repoWithSuffix.replace(/\.git$/i, '');
  if (!repo || repo.startsWith('.')) return null;
  let service: string;
  if (endpoint === 'info/refs') {
    if (method !== 'GET') return null;
    service = url.searchParams.get('service') ?? '';
    if (!SERVICES.has(service)) return null; // dumb HTTP protocol is not supported
  } else {
    if (method !== 'POST') return null;
    service = endpoint;
  }
  return { owner, repo, endpoint, service, write: service === 'git-receive-pack' };
}

export function parseBasicToken(header: string | undefined): string | null {
  if (!header?.startsWith('Basic ')) return null;
  let decoded: string;
  try {
    decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  } catch {
    return null;
  }
  const separator = decoded.indexOf(':');
  if (separator < 0) return null;
  const username = decoded.slice(0, separator);
  const password = decoded.slice(separator + 1);
  // Accept the token as password (any username) or as username with empty password.
  return password || username || null;
}

@Injectable()
export class GitGatewayService {
  private readonly logger = new Logger(GitGatewayService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly git: GitInfrastructureService,
    private readonly credentials: GitCredentialsService,
    private readonly authorization: AuthorizationService,
    private readonly limiter: RateLimiterService,
    private readonly entitlements: EntitlementService,
  ) {}

  async handle(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    void reply.header(REQUEST_ID_HEADER, request.id);
    const parsed = parseGitRequest(request.method, request.url);
    if (!parsed) return this.plain(reply, 404, 'Not found');

    const limit = await this.limiter.consume(`git:${request.ip}`);
    if (!limit.allowed) {
      void reply.header('retry-after', String(limit.retryAfterSeconds));
      return this.plain(reply, 429, 'Too many requests');
    }

    const token = parseBasicToken(request.headers.authorization);
    let principal: GitTokenPrincipal | null = null;
    if (token) {
      principal = await this.credentials.authenticate(token);
      if (!principal) return this.challenge(reply, 'Invalid or expired token');
    }

    const repository = await (principal
      ? this.db.user(principal.userId, (tx) => this.findRepository(tx, parsed))
      : this.db.context({}, (tx) => this.findRepository(tx, parsed)));

    if (!principal) {
      // Anonymous: only reads of public repositories. Unknown and private
      // repositories both answer 401, so existence is not revealed.
      if (!repository || repository.visibility !== 'PUBLIC' || parsed.write) {
        return this.challenge(reply, 'Authentication required');
      }
      return this.forward(request, reply, repository, parsed, null);
    }

    if (!repository) return this.plain(reply, 404, 'Repository not found');
    const requiredScope = parsed.write ? 'git:write' : 'git:read';
    if (
      !principal.scopes.includes(requiredScope) &&
      !(requiredScope === 'git:read' && principal.scopes.includes('git:write'))
    ) {
      return this.plain(reply, 403, `Token lacks the ${requiredScope} scope`);
    }
    const decision = await this.authorization.resolve(principal.userId, {
      tenantId: repository.tenantId,
      repositoryId: repository.id,
    });
    if (decision.outcome === 'not_found') return this.plain(reply, 404, 'Repository not found');
    const needed = parsed.write ? Permission.REPOSITORY_WRITE : Permission.REPOSITORY_READ;
    if (!decision.context.permissions.has(needed))
      return this.plain(reply, 403, 'Permission denied');
    // Storage quota (ADR-0017): pushes are refused while the tenant is over its limit.
    if (parsed.write && parsed.endpoint === 'git-receive-pack') {
      try {
        await this.db.tenant(repository.tenantId, principal.userId, (tx) =>
          this.entitlements.assertStorageAvailableInTx(tx, repository.tenantId),
        );
      } catch (error) {
        if (error instanceof HttpException && error.getStatus() === 402) {
          return this.plain(reply, 403, 'Storage quota of this workspace is exceeded');
        }
        throw error;
      }
    }

    const instance = await this.git.instance(repository.gitInstanceId);
    const credentials = await this.git.credentials(principal.userId, instance);
    return this.forward(request, reply, repository, parsed, credentials);
  }

  private findRepository(
    tx: Parameters<Parameters<DatabaseService['context']>[1]>[0],
    parsed: ParsedGitRequest,
  ) {
    return tx.repository.findUnique({
      where: { ownerSlug_nameKey: { ownerSlug: parsed.owner, nameKey: parsed.repo.toLowerCase() } },
      select: {
        id: true,
        tenantId: true,
        visibility: true,
        gitInstanceId: true,
        forgejoOwner: true,
        forgejoName: true,
      },
    });
  }

  private async forward(
    request: FastifyRequest,
    reply: FastifyReply,
    repository: {
      id: string;
      tenantId: string;
      gitInstanceId: string;
      forgejoOwner: string;
      forgejoName: string;
    },
    parsed: ParsedGitRequest,
    credentials: { forgejoUsername: string; token: string } | null,
    retried = false,
    bufferedBody?: Buffer,
  ): Promise<void> {
    // Fetch negotiation bodies (wants/haves) are small: buffer them so a fetch
    // that races an organization rename can be retried. Pushes stream (no retry).
    let body = bufferedBody;
    if (!retried && request.method === 'POST' && parsed.endpoint === 'git-upload-pack') {
      const read = await readLimited(request.raw, UPLOAD_PACK_BUFFER_LIMIT);
      if (!read) return this.plain(reply, 413, 'Fetch request too large');
      body = read;
    }
    const replayable = request.method === 'GET' || body !== undefined;
    const instance = await this.git.instance(repository.gitInstanceId);
    const target = new URL(
      `/${encodeURIComponent(repository.forgejoOwner)}/${encodeURIComponent(repository.forgejoName)}.git/${parsed.endpoint}`,
      instance.client.baseUrl,
    );
    if (parsed.endpoint === 'info/refs') target.searchParams.set('service', parsed.service);

    const headers: Record<string, string> = {};
    for (const name of FORWARD_REQUEST_HEADERS) {
      const value = request.headers[name];
      if (typeof value === 'string') headers[name] = value;
    }
    if (body !== undefined) {
      delete headers['transfer-encoding'];
      headers['content-length'] = String(body.length);
    }
    if (credentials) {
      headers.authorization = `Basic ${Buffer.from(`${credentials.forgejoUsername}:${credentials.token}`).toString('base64')}`;
    }

    if (!retried) reply.hijack();
    const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
    let retryWith: typeof repository | null = null;
    await new Promise<void>((resolve) => {
      const upstream = send(
        target,
        { method: request.method, headers, timeout: 300_000 },
        (response) => {
          // An organization rename in Git hosting lands before the platform's
          // mapping is updated (worker): Forgejo then answers 404 or redirects
          // (307) the old path. Internal redirects never reach clients; re-read
          // the mapping and retry once (replayable requests: GET, buffered fetch).
          const code = response.statusCode ?? 0;
          if (code >= 300 && code !== 401) {
            this.logger.warn(
              {
                requestId: request.id,
                status: code,
                method: request.method,
                retried,
                endpoint: parsed.endpoint,
              },
              'Git backend answered with a non-success status',
            );
          }
          if ((code === 404 || (code >= 300 && code < 400)) && replayable && !retried) {
            response.resume();
            response.on('end', () => {
              // Wait (up to ~3 s) for the worker's mapping transaction to commit.
              void this.awaitMappingChange(repository)
                .then((current) => {
                  if (
                    current &&
                    (current.forgejoOwner !== repository.forgejoOwner ||
                      current.forgejoName !== repository.forgejoName)
                  ) {
                    retryWith = current;
                  } else {
                    reply.raw.writeHead(404, {
                      'content-type': 'text/plain',
                      [REQUEST_ID_HEADER]: request.id,
                    });
                    reply.raw.end('Repository not found\n');
                  }
                  resolve();
                })
                .catch(() => {
                  reply.raw.writeHead(503, {
                    'content-type': 'text/plain',
                    [REQUEST_ID_HEADER]: request.id,
                  });
                  reply.raw.end('Git service unavailable\n');
                  resolve();
                });
            });
            return;
          }
          if (code >= 300 && code < 400) {
            // Internal redirects never reach clients (they would expose Forgejo
            // paths); a rename still settling is transient.
            response.resume();
            reply.raw.writeHead(503, {
              'content-type': 'text/plain',
              'retry-after': '1',
              [REQUEST_ID_HEADER]: request.id,
            });
            reply.raw.end('Repository is being renamed, retry shortly\n');
            resolve();
            return;
          }
          const out: Record<string, string | string[]> = { [REQUEST_ID_HEADER]: request.id };
          for (const name of FORWARD_RESPONSE_HEADERS) {
            const value = (response.headers as IncomingHttpHeaders)[name];
            if (value !== undefined) out[name] = value as string;
          }
          // Forgejo's own auth challenges never reach the client: the gateway decided already.
          const status = response.statusCode === 401 ? 403 : (response.statusCode ?? 502);
          reply.raw.writeHead(status, out);
          response.pipe(reply.raw);
          response.on('end', resolve);
          response.on('error', () => {
            reply.raw.destroy();
            resolve();
          });
        },
      );
      upstream.on('error', (error) => {
        this.logger.error(
          { reason: error.message, requestId: request.id },
          'Git backend request failed',
        );
        if (!reply.raw.headersSent) {
          reply.raw.writeHead(503, {
            'content-type': 'text/plain',
            [REQUEST_ID_HEADER]: request.id,
          });
          reply.raw.end('Git service unavailable\n');
        } else {
          reply.raw.destroy();
        }
        resolve();
      });
      upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')));
      if (body !== undefined) upstream.end(body);
      else if (request.method === 'POST') request.raw.pipe(upstream);
      else upstream.end();
    });
    if (retryWith) await this.forward(request, reply, retryWith, parsed, credentials, true, body);
  }

  /** Re-reads the repository mapping until it differs from `repository` (or ~3 s pass). */
  private async awaitMappingChange(repository: {
    id: string;
    tenantId: string;
    forgejoOwner: string;
    forgejoName: string;
  }) {
    let current = null;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await new Promise((r) => setTimeout(r, 300));
      current = await this.db.tenant(repository.tenantId, null, (tx) =>
        tx.repository.findUnique({
          where: { id: repository.id },
          select: {
            id: true,
            tenantId: true,
            gitInstanceId: true,
            forgejoOwner: true,
            forgejoName: true,
          },
        }),
      );
      if (
        !current ||
        current.forgejoOwner !== repository.forgejoOwner ||
        current.forgejoName !== repository.forgejoName
      ) {
        return current;
      }
    }
    return current;
  }

  private plain(reply: FastifyReply, status: number, message: string): void {
    void reply
      .status(status)
      .header('content-type', 'text/plain; charset=utf-8')
      .send(`${message}\n`);
  }

  private challenge(reply: FastifyReply, message: string): void {
    void reply.header('www-authenticate', 'Basic realm="SEP Git", charset="UTF-8"');
    this.plain(reply, 401, message);
  }
}

/** Upper bound for buffered fetch negotiation bodies. */
const UPLOAD_PACK_BUFFER_LIMIT = 16 * 1024 * 1024;

/** Reads a request stream into memory; null when it exceeds `limit` bytes. */
async function readLimited(stream: NodeJS.ReadableStream, limit: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const data = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    size += data.length;
    if (size > limit) return null;
    chunks.push(data);
  }
  return Buffer.concat(chunks);
}
