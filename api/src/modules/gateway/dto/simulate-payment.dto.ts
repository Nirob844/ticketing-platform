import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export enum SimulatePaymentAction {
  SUCCEED = 'SUCCEED',
  FAIL = 'FAIL',
  SUCCEED_DUPLICATE = 'SUCCEED_DUPLICATE',
  SUCCEED_LATE = 'SUCCEED_LATE',
}

export class SimulatePaymentDto {
  @ApiProperty({ example: 'PAY-5CC0E67AA95F', maxLength: 64 })
  @IsString()
  @MaxLength(64)
  paymentRef!: string;

  @ApiProperty({
    enum: SimulatePaymentAction,
    example: SimulatePaymentAction.SUCCEED,
    description:
      'SUCCEED: pay once | FAIL: send payment.failed | SUCCEED_DUPLICATE: send same event_id twice | SUCCEED_LATE: expire hold 9m ago & send payment.succeeded',
  })
  @IsEnum(SimulatePaymentAction)
  action!: SimulatePaymentAction;

  @ApiPropertyOptional({
    example: 100,
    description: 'Optional whole BDT override to test AMOUNT_MISMATCH',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  amountOverride?: number;
}
