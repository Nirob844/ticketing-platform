import { Controller, Get, Param, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthenticatedRequest, SessionService } from '../auth';
import { SeatEventsQueryDto } from './dto/seat-events-query.dto';
import { EventsService } from './events.service';
import {
  ApiGetEventSeatsDoc,
  ApiGetSeatEventsDoc,
  ApiListEventsDoc,
} from './events.swagger';

@ApiTags('Events')
@Controller('events')
export class EventsController {
  constructor(
    private readonly events: EventsService,
    private readonly sessions: SessionService,
  ) {}

  @Get()
  @ApiListEventsDoc()
  list() {
    return this.events.listEvents();
  }

  @Get(':id/seats')
  @ApiGetEventSeatsDoc()
  async getSeats(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    const token = req.cookies?.[this.sessions.getCookieName()] as string | undefined;
    const session = await this.sessions.getSession(token);
    return this.events.getEventSeats(id, session?.userId);
  }

  @Get(':id/seat-events')
  @ApiGetSeatEventsDoc()
  getSeatEvents(@Param('id') id: string, @Query() query: SeatEventsQueryDto) {
    return this.events.getSeatEventsSince(id, query.afterSeq ?? 0);
  }
}
