import { applyDecorators } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiResponse } from '@nestjs/swagger';

export const ApiCreateHoldDoc = () =>
  applyDecorators(
    ApiCookieAuth(),
    ApiHeader({
      name: 'Idempotency-Key',
      required: false,
      description: 'Prevents duplicate holds on retries or double clicks (TC-15)',
    }),
    ApiOperation({
      summary: 'Create an all-or-nothing 8-minute seat hold with concurrency & lonely-seat checks',
    }),
    ApiResponse({ status: 201, description: 'Hold created with authoritative pricing breakdown' }),
    ApiResponse({
      status: 409,
      description: 'Seat(s) already taken or Idempotency-Key reused with different payload',
    }),
    ApiResponse({
      status: 422,
      description: 'Validation failed (lists all rule violations at once)',
    }),
    ApiResponse({ status: 429, description: 'Per-account hold rate limit exceeded' }),
  );
