import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SimulatePaymentDto } from './dto/simulate-payment.dto';
import { GatewayService } from './gateway.service';
import { ApiGetGatewayInfoDoc, ApiSimulatePaymentDoc } from './gateway.swagger';

@ApiTags('Fake Payment Gateway')
@Controller('gateway')
export class GatewayController {
  constructor(private readonly gateway: GatewayService) {}

  @Get(':paymentRef')
  @ApiGetGatewayInfoDoc()
  getInfo(@Param('paymentRef') paymentRef: string) {
    return this.gateway.getGatewayInfo(paymentRef);
  }

  @Post('simulate')
  @HttpCode(HttpStatus.OK)
  @ApiSimulatePaymentDoc()
  simulate(@Body() dto: SimulatePaymentDto) {
    return this.gateway.simulate(dto);
  }
}
