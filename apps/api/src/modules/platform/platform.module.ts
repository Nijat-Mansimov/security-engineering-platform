import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { BillingModule } from '../billing/billing.module';
import { GitModule } from '../git/git.module';
import { PlatformController } from './platform.controller';
import { PlatformService } from './platform.service';

@Module({
  imports: [AuditModule, BillingModule, GitModule],
  controllers: [PlatformController],
  providers: [PlatformService],
})
export class PlatformModule {}
