import { applyDecorators } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiResponse } from '@nestjs/swagger';

export const ApiGetGatewayInfoDoc = () =>
  applyDecorators(
    ApiOperation({ summary: 'Get booking summary for the fake payment gateway screen' }),
    ApiOkResponse({ description: 'Payment reference details with payable BDT amount & status' }),
    ApiNotFoundResponse({ description: 'Payment reference not found' }),
  );

export const ApiSimulatePaymentDoc = () =>
  applyDecorators(
    ApiOperation({
      summary:
        'Fake payment gateway simulator: signs and POSTs real webhook(s) to /webhooks/payment',
    }),
    ApiResponse({ status: 200, description: 'Signed webhook delivery result(s)' }),
    ApiResponse({ status: 403, description: 'Test hook disabled in production' }),
    ApiResponse({ status: 404, description: 'Payment reference not found' }),
  );
