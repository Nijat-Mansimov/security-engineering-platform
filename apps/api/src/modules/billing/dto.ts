import { ApiProperty } from '@nestjs/swagger';
import { Matches } from 'class-validator';

export class ChangePlanDto {
  @ApiProperty({ example: 'team' })
  @Matches(/^[a-z][a-z0-9-]{1,63}$/)
  planKey!: string;
}
