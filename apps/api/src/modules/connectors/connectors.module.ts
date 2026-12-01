import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { ConnectorsController } from './connectors.controller';
import { ConnectorsService } from './connectors.service';

/** Connector agents: registration, enrollment tokens, instances (ADR-0016). */
@Module({
  imports: [AuditModule],
  controllers: [ConnectorsController],
  providers: [ConnectorsService],
})
export class ConnectorsModule {}
