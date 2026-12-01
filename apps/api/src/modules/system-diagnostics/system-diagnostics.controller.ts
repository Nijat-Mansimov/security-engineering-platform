import { Controller, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import {
  ApiGatewayTimeoutResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiSecurity,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { Public } from '../../common/auth/auth.decorators';
import { DiagnosticsTokenGuard } from './diagnostics-token.guard';
import { QueuePingResultDto } from './dto/queue-ping-result.dto';
import { SystemDiagnosticsService } from './system-diagnostics.service';

@ApiTags('system')
// Not platform-authenticated: protected by its own token guard (operational endpoint).
@Public()
@ApiSecurity('diagnostics')
@Controller('system/diagnostics')
@UseGuards(DiagnosticsTokenGuard)
export class SystemDiagnosticsController {
  constructor(private readonly diagnostics: SystemDiagnosticsService) {}

  @Post('queue-ping')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: QueuePingResultDto, description: 'Worker processed the job' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid diagnostics token' })
  @ApiNotFoundResponse({ description: 'Diagnostics are disabled' })
  @ApiGatewayTimeoutResponse({ description: 'Worker did not complete the job in time' })
  queuePing(@Req() request: FastifyRequest): Promise<QueuePingResultDto> {
    return this.diagnostics.queuePing(request.id);
  }
}
