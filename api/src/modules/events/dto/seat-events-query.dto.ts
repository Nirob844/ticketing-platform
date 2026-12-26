import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Min } from 'class-validator';

export class SeatEventsQueryDto {
  @ApiPropertyOptional({
    example: 0,
    minimum: 0,
    default: 0,
    description: 'Return seat state deltas strictly after this sequence number',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  afterSeq?: number;
}
