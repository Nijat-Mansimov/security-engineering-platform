import { ApiProperty } from '@nestjs/swagger';

export class QueuePingResultDto {
  @ApiProperty({ example: '42' })
  jobId!: string;

  @ApiProperty({ enum: ['completed'] })
  status!: 'completed';

  @ApiProperty({ format: 'uuid', description: 'Row written by the worker in system_checks' })
  systemCheckId!: string;

  @ApiProperty({ format: 'date-time' })
  processedAt!: string;

  @ApiProperty({ description: 'Enqueue-to-completion latency observed by the API' })
  roundTripMs!: number;
}
