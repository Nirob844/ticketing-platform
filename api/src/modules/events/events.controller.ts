import { Controller, Get, Param, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthenticatedRequest, SessionService } from '../auth';
import { EventsService } from './events.service';
import { ApiGetEventSeatsDoc, ApiListEventsDoc } from './events.swagger';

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
}
