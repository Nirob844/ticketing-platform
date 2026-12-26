import { ApiProperty } from '@nestjs/swagger';
import { Matches } from 'class-validator';

const DATE_YYYY_MM_DD = /^\d{4}-\d{2}-\d{2}$/;

export class DateRangeQueryDto {
  @ApiProperty({ example: '2026-12-01', description: 'Start date in Asia/Dhaka (YYYY-MM-DD)' })
  @Matches(DATE_YYYY_MM_DD, { message: 'startDate must be formatted as YYYY-MM-DD' })
  startDate!: string;

  @ApiProperty({ example: '2027-01-14', description: 'End date in Asia/Dhaka (YYYY-MM-DD)' })
  @Matches(DATE_YYYY_MM_DD, { message: 'endDate must be formatted as YYYY-MM-DD' })
  endDate!: string;
}
