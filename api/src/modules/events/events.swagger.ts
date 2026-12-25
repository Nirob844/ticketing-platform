import { applyDecorators } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse, ApiOperation } from '@nestjs/swagger';

export const ApiListEventsDoc = () =>
  applyDecorators(
    ApiOperation({ summary: 'List published events with venue and section pricing' }),
    ApiOkResponse({ description: 'Published events list with server timestamp' }),
  );

export const ApiGetEventSeatsDoc = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Get full seat map for an event (expired holds appear AVAILABLE immediately)',
    }),
    ApiOkResponse({ description: 'Seat map snapshot with currentSeq and serverTime' }),
    ApiNotFoundResponse({ description: 'Event not found' }),
  );
