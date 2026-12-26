import { applyDecorators } from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
} from '@nestjs/swagger';

export const ApiDailyRevenueReportDoc = () =>
  applyDecorators(
    ApiCookieAuth(),
    ApiOperation({
      summary:
        'Report 1: Daily revenue (payable) & bookings per Asia/Dhaka business day (includes zero-sales days)',
    }),
    ApiOkResponse({ description: 'Daily revenue breakdown and totals for the requested range' }),
    ApiForbiddenResponse({ description: 'Organizer role required (customers receive 403)' }),
    ApiNotFoundResponse({ description: 'Event not found or belongs to another organizer' }),
  );

export const ApiOccupancyReportDoc = () =>
  applyDecorators(
    ApiCookieAuth(),
    ApiOperation({
      summary: 'Report 2: Seats sold and occupancy per section, plus refunds paid',
    }),
    ApiOkResponse({ description: 'Section occupancy and refund totals' }),
    ApiForbiddenResponse({ description: 'Organizer role required (customers receive 403)' }),
    ApiNotFoundResponse({ description: 'Event not found or belongs to another organizer' }),
  );

export const ApiBookingListReportDoc = () =>
  applyDecorators(
    ApiCookieAuth(),
    ApiOperation({
      summary:
        'Report 3: Keyset-paginated booking list with pg_trgm email search and status/date filters',
    }),
    ApiOkResponse({ description: 'Paginated bookings with nextCursor and hasNextPage' }),
    ApiForbiddenResponse({ description: 'Organizer role required (customers receive 403)' }),
    ApiNotFoundResponse({ description: 'Event not found or belongs to another organizer' }),
  );
