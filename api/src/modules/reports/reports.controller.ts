import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { AuthGuard, CurrentUser, Roles, RolesGuard, SessionData } from '../auth';
import {
  BookingListQueryDto,
  OptionalDateRangeQueryDto,
} from './dto/booking-list-query.dto';
import { DateRangeQueryDto } from './dto/date-range.dto';
import { ReportsService } from './reports.service';
import {
  ApiBookingListReportDoc,
  ApiDailyRevenueReportDoc,
  ApiOccupancyReportDoc,
} from './reports.swagger';

@ApiTags('Reports')
@Controller('reports')
@UseGuards(AuthGuard, RolesGuard)
@Roles(UserRole.ORGANIZER)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('events/:eventId/daily-revenue')
  @ApiDailyRevenueReportDoc()
  dailyRevenue(
    @CurrentUser() user: SessionData,
    @Param('eventId') eventId: string,
    @Query() query: DateRangeQueryDto,
  ) {
    return this.reports.getDailyRevenue(user, eventId, query);
  }

  @Get('events/:eventId/occupancy')
  @ApiOccupancyReportDoc()
  occupancy(
    @CurrentUser() user: SessionData,
    @Param('eventId') eventId: string,
    @Query() query: OptionalDateRangeQueryDto,
  ) {
    return this.reports.getSectionOccupancy(user, eventId, query);
  }

  @Get('events/:eventId/bookings')
  @ApiBookingListReportDoc()
  listBookings(
    @CurrentUser() user: SessionData,
    @Param('eventId') eventId: string,
    @Query() query: BookingListQueryDto,
  ) {
    return this.reports.listEventBookings(user, eventId, query);
  }
}
