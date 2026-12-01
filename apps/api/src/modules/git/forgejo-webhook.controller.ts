import {
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { ApiExcludeController } from '@nestjs/swagger';
import { verifyHmacSha256Hex } from '@sep/crypto';
import { userIdFromForgejoUsername } from '@sep/forgejo';
import { createJobEnvelope, GitJobName, QueueName } from '@sep/shared-types';
import type { Queue } from 'bullmq';
import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { Public, SkipRateLimit } from '../../common/auth/auth.decorators';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { REDIS_CLIENT } from '../../infrastructure/redis/redis.module';
import { type AuditAction, AuditService } from '../audit/audit.service';
import { GitInfrastructureService } from './git-infrastructure.service';

const REPLAY_WINDOW_SECONDS = 7 * 24 * 60 * 60;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface PushPayload {
  ref?: unknown;
  before?: unknown;
  after?: unknown;
  commits?: unknown;
  repository?: { id?: unknown };
  pusher?: { login?: unknown };
}

/**
 * Receives Forgejo organization webhooks (internal network only). Every
 * delivery must carry a valid HMAC-SHA256 signature made with the per-tenant
 * secret; replays are rejected by delivery id. Push events are audited and
 * handed to the worker (repository indexing, Phase 3).
 */
@ApiExcludeController()
@Public()
@SkipRateLimit()
@Controller('internal/git/webhooks/forgejo')
export class ForgejoWebhookController {
  private readonly logger = new Logger(ForgejoWebhookController.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly git: GitInfrastructureService,
    private readonly audit: AuditService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @InjectQueue(QueueName.GIT) private readonly queue: Queue,
  ) {}

  @Post(':tenantId')
  @HttpCode(HttpStatus.ACCEPTED)
  async receive(
    @Param('tenantId', new ParseUUIDPipe()) tenantId: string,
    @Headers('x-forgejo-signature') signature: string | undefined,
    @Headers('x-forgejo-delivery') delivery: string | undefined,
    @Headers('x-forgejo-event') event: string | undefined,
    @Req() request: FastifyRequest & { rawBody?: Buffer },
  ): Promise<{ status: string }> {
    const raw = request.rawBody;
    if (
      !raw ||
      !signature ||
      !verifyHmacSha256Hex(this.git.webhookSecret(tenantId), raw, signature)
    ) {
      this.logger.warn(
        { tenantId, requestId: request.id },
        'Rejected webhook with invalid signature',
      );
      throw new UnauthorizedException();
    }
    if (!delivery || !UUID_RE.test(delivery)) throw new UnauthorizedException();
    const fresh = await this.redis.set(
      `sep:webhook:forgejo:${delivery}`,
      '1',
      'EX',
      REPLAY_WINDOW_SECONDS,
      'NX',
    );
    if (fresh !== 'OK') return { status: 'duplicate' };

    if (event !== 'push') return { status: 'ignored' };
    const payload = request.body as PushPayload;
    const forgejoRepoId = payload.repository?.id;
    if (typeof forgejoRepoId !== 'number') return { status: 'ignored' };

    // The tenant's own instance (shared or dedicated, ADR-0019): repository ids are per instance.
    const repository = await this.db.tenant(tenantId, null, async (tx) => {
      const tenant = await tx.tenant.findUnique({
        where: { id: tenantId },
        select: { gitInstanceId: true },
      });
      const instanceId = tenant?.gitInstanceId ?? (await this.git.sharedId());
      return tx.repository.findUnique({
        where: { gitInstanceId_forgejoRepoId: { gitInstanceId: instanceId, forgejoRepoId } },
        select: { id: true },
      });
    });
    if (!repository) throw new NotFoundException();

    const pusherLogin = typeof payload.pusher?.login === 'string' ? payload.pusher.login : '';
    const pusherUserId = userIdFromForgejoUsername(pusherLogin);
    const ref = typeof payload.ref === 'string' ? payload.ref.slice(0, 255) : '';
    const before = typeof payload.before === 'string' ? payload.before : '';
    const after = typeof payload.after === 'string' ? payload.after : '';
    const commitCount = Array.isArray(payload.commits) ? payload.commits.length : 0;

    await this.db.tenant(tenantId, null, (tx) =>
      this.audit.record(
        tx,
        {
          tenantId,
          actorUserId: pusherUserId,
          action: 'git.push' as AuditAction,
          targetType: 'repository',
          targetId: repository.id,
          metadata: { ref, before, after, commitCount },
        },
        { requestId: request.id, ipAddress: null },
      ),
    );
    if (/^[0-9a-f]{40,64}$/.test(before) && /^[0-9a-f]{40,64}$/.test(after)) {
      await this.queue.add(
        GitJobName.PUSH_RECEIVED,
        createJobEnvelope({
          correlationId: delivery,
          tenantId,
          payload: { repositoryId: repository.id, ref, before, after, pusherUserId, commitCount },
        }),
      );
    }
    return { status: 'accepted' };
  }
}
