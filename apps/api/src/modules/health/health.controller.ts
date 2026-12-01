import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import {
  ApiExtraModels,
  ApiOkResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { Public, SkipRateLimit } from '../../common/auth/auth.decorators';
import { ComponentHealthDto, LivenessDto, ReadinessDto } from './dto/health.dto';
import { HealthService } from './health.service';

/**
 * Unauthenticated by design (orchestrator probes). Responses contain component
 * status only — no versions, hostnames or error messages.
 */
@ApiTags('health')
@Public()
@SkipRateLimit()
@ApiExtraModels(ComponentHealthDto)
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get('live')
  @ApiOkResponse({ type: LivenessDto, description: 'The process is running' })
  live(): LivenessDto {
    return { status: 'ok' };
  }

  @Get('ready')
  @ApiOkResponse({ type: ReadinessDto, description: 'All dependencies are reachable' })
  @ApiServiceUnavailableResponse({ type: ReadinessDto, description: 'A dependency is down' })
  async ready(@Res({ passthrough: true }) reply: FastifyReply): Promise<ReadinessDto> {
    const report = await this.health.readiness();
    if (report.status !== 'ok') {
      void reply.status(HttpStatus.SERVICE_UNAVAILABLE);
    }
    return report;
  }
}
