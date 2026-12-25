import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  RawBodyRequest,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { PaymentsService } from './payments.service';
import { ApiPaymentWebhookDoc } from './payments.swagger';

@ApiTags('Payments')
@Controller('webhooks')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post('payment')
  @HttpCode(HttpStatus.OK)
  @ApiPaymentWebhookDoc()
  handlePayment(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-timestamp') timestamp: string | undefined,
    @Headers('x-signature') signature: string | undefined,
  ) {
    if (!req.rawBody) {
      throw new BadRequestException({
        code: 'MISSING_RAW_BODY',
        message: 'Raw request body is required for webhook HMAC verification.',
      });
    }
    return this.payments.handlePaymentWebhook(
      req.rawBody.toString('utf8'),
      timestamp,
      signature,
    );
  }
}
