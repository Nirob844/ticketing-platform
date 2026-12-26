import { ApiPropertyOptional } from '@nestjs/swagger';
import { BookingStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

const DATE_YYYY_MM_DD = /^\d{4}-\d{2}-\d{2}$/;

export class BookingListQueryDto {
  @ApiPropertyOptional({
    example: 'rahman',
    description: 'Substring email search (accelerated by pg_trgm GIN index)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: BookingStatus, description: 'Filter by booking status' })
  @IsOptional()
  @IsEnum(BookingStatus)
  status?: BookingStatus;

  @ApiPropertyOptional({
    example: '2026-12-01',
    description: 'Optional createdAt start (Asia/Dhaka)',
  })
  @IsOptional()
  @Matches(DATE_YYYY_MM_DD, { message: 'startDate must be formatted as YYYY-MM-DD' })
  startDate?: string;

  @ApiPropertyOptional({
    example: '2027-01-14',
    description: 'Optional createdAt end (Asia/Dhaka)',
  })
  @IsOptional()
  @Matches(DATE_YYYY_MM_DD, { message: 'endDate must be formatted as YYYY-MM-DD' })
  endDate?: string;

  @ApiPropertyOptional({ description: 'Opaque keyset cursor returned by previous page' })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  cursor?: string;

  @ApiPropertyOptional({ example: 25, minimum: 1, maximum: 100, default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class OptionalDateRangeQueryDto {
  @ApiPropertyOptional({ example: '2026-12-01', description: 'Optional start date in Asia/Dhaka' })
  @IsOptional()
  @Matches(DATE_YYYY_MM_DD, { message: 'startDate must be formatted as YYYY-MM-DD' })
  startDate?: string;

  @ApiPropertyOptional({ example: '2027-01-14', description: 'Optional end date in Asia/Dhaka' })
  @IsOptional()
  @Matches(DATE_YYYY_MM_DD, { message: 'endDate must be formatted as YYYY-MM-DD' })
  endDate?: string;
}
