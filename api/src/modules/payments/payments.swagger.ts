import { applyDecorators } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiResponse } from '@nestjs/swagger';

export const ApiPaymentWebhookDoc = () =>
  applyDecorators(
    ApiHeader({ name: 'X-Timestamp', required: true, description: 'Unix seconds (±5 min window)' }),
    ApiHeader({
      name: 'X-Signature',
      required: true,
      description: 'Hex HMAC-SHA256 of "{timestamp}.{raw_body}"',
    }),
    ApiOperation({
      summary: 'Process signed payment webhook (only source of truth for marking bookings PAID)',
    }),
    ApiResponse({ status: 200, description: 'Webhook audited and processed idempotently' }),
    ApiResponse({ status: 400, description: 'Malformed webhook body (still audited)' }),
    ApiResponse({
      status: 401,
      description: 'Invalid signature or stale timestamp (still audited)',
    }),
  );
