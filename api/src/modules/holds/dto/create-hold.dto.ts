import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class CreateHoldDto {
  @ApiProperty({
    example: 'dhaka-winter-concert',
    description: 'Event UUID or slug',
  })
  @IsString()
  eventId!: string;

  @ApiProperty({
    example: ['C-5', 'C-6'],
    description: 'Seat codes to hold atomically (all-or-nothing)',
    type: [String],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsString({ each: true })
  seatCodes!: string[];

  @ApiPropertyOptional({ example: 'STAGE15', description: 'Optional promotion coupon code' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() || undefined : undefined))
  @IsString()
  @MaxLength(64)
  couponCode?: string;
}
