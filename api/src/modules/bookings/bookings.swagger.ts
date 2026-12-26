import { applyDecorators } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiQuery, ApiResponse } from '@nestjs/swagger';

export const ApiListBookingsDoc = () =>
  applyDecorators(
    ApiCookieAuth(),
    ApiQuery({ name: 'eventId', required: false, description: 'Optional event UUID filter' }),
    ApiOperation({
      summary: 'List current customer bookings (or organizer bookings for own events)',
    }),
    ApiResponse({ status: 200, description: 'Scoped bookings list' }),
  );

export const ApiGetBookingDoc = () =>
  applyDecorators(
    ApiCookieAuth(),
    ApiOperation({ summary: 'Get booking detail with seats and tickets (404 if not owner)' }),
    ApiResponse({ status: 200, description: 'Booking detail' }),
    ApiResponse({ status: 404, description: 'Booking not found or belongs to another user' }),
  );

export const ApiCancelBookingDoc = () =>
  applyDecorators(
    ApiCookieAuth(),
    ApiOperation({
      summary:
        'Cancel some or all PAID seats, compute tiered refund, void tickets, and release seats',
    }),
    ApiResponse({ status: 200, description: 'Seats cancelled and refund calculated' }),
    ApiResponse({ status: 404, description: 'Booking not found or belongs to another customer' }),
    ApiResponse({
      status: 409,
      description: 'Booking not cancellable or seat(s) already cancelled',
    }),
  );
