import { Module } from '@nestjs/common';
import { DiagnosticsTokenGuard } from './diagnostics-token.guard';
import { SystemDiagnosticsController } from './system-diagnostics.controller';
import { SystemDiagnosticsService } from './system-diagnostics.service';
import { SystemQueueEvents } from './system-queue-events.provider';

@Module({
  controllers: [SystemDiagnosticsController],
  providers: [SystemDiagnosticsService, SystemQueueEvents, DiagnosticsTokenGuard],
})
export class SystemDiagnosticsModule {}
