import { Global, Injectable, Logger, Module } from '@nestjs/common';

/**
 * In-process domain events. Publishers (e.g. tenancy) do not know their
 * subscribers (e.g. git access synchronisation), keeping modules decoupled.
 * Events are published AFTER the originating transaction committed; handlers
 * run asynchronously and must be idempotent. Durable delivery is provided by
 * the BullMQ jobs that handlers enqueue.
 */
export type DomainEvent =
  | { type: 'tenant.access_changed'; tenantId: string; reason: string; correlationId: string }
  | { type: 'repository.created'; tenantId: string; repositoryId: string; correlationId: string }
  | { type: 'repository.changed'; tenantId: string; repositoryId: string; correlationId: string }
  | { type: 'repository.deleted'; tenantId: string; repositoryId: string; correlationId: string }
  | {
      type: 'organization.renamed';
      tenantId: string;
      organizationId: string;
      newSlug: string;
      correlationId: string;
    };

type Handler<E extends DomainEvent> = (event: E) => Promise<void> | void;

@Injectable()
export class DomainEventBus {
  private readonly logger = new Logger(DomainEventBus.name);
  private readonly handlers = new Map<DomainEvent['type'], Handler<DomainEvent>[]>();

  subscribe<T extends DomainEvent['type']>(
    type: T,
    handler: Handler<Extract<DomainEvent, { type: T }>>,
  ): void {
    const list = this.handlers.get(type) ?? [];
    list.push(handler as Handler<DomainEvent>);
    this.handlers.set(type, list);
  }

  publish(event: DomainEvent): void {
    for (const handler of this.handlers.get(event.type) ?? []) {
      void Promise.resolve()
        .then(() => handler(event))
        .catch((error: unknown) =>
          this.logger.error(
            { eventType: event.type, reason: error instanceof Error ? error.message : 'unknown' },
            'Domain event handler failed',
          ),
        );
    }
  }
}

@Global()
@Module({ providers: [DomainEventBus], exports: [DomainEventBus] })
export class DomainEventsModule {}
