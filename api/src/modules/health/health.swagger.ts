import { applyDecorators } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiServiceUnavailableResponse } from '@nestjs/swagger';

export const ApiHealthCheckDoc = () =>
  applyDecorators(
    ApiOperation({ summary: 'Check API, PostgreSQL, Redis health and current server time' }),
    ApiOkResponse({ description: 'Service healthy with dependency status & ISO server timestamp' }),
    ApiServiceUnavailableResponse({
      description: 'One or more dependencies (postgres/redis) degraded',
    }),
  );
