import { ApiProperty } from '@nestjs/swagger';
import type { ComponentHealth, ComponentStatus, HealthReport } from '@sep/shared-types';

export class LivenessDto {
  @ApiProperty({ enum: ['ok'], example: 'ok' })
  status!: 'ok';
}

export class ComponentHealthDto implements ComponentHealth {
  @ApiProperty({ enum: ['ok', 'error'] })
  status!: ComponentStatus;

  @ApiProperty({ example: 3 })
  latencyMs!: number;
}

export class ReadinessDto implements HealthReport {
  @ApiProperty({ enum: ['ok', 'error'] })
  status!: ComponentStatus;

  @ApiProperty({
    type: 'object',
    additionalProperties: { $ref: '#/components/schemas/ComponentHealthDto' },
    example: { database: { status: 'ok', latencyMs: 2 }, redis: { status: 'ok', latencyMs: 1 } },
  })
  checks!: Record<string, ComponentHealthDto>;
}
