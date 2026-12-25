import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { AuthGuard, CurrentUser, Roles, RolesGuard, SessionData } from '../auth';
import { BookingsService } from './bookings.service';
import {
  ApiCancelBookingDoc,
  ApiGetBookingDoc,
  ApiListBookingsDoc,
} from './bookings.swagger';
import { CancelBookingDto } from './dto/cancel-booking.dto';

@ApiTags('Bookings')
@Controller('bookings')
@UseGuards(AuthGuard, RolesGuard)
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}

  @Get()
  @ApiListBookingsDoc()
  list(@CurrentUser() user: SessionData, @Query('eventId') eventId?: string) {
    return this.bookings.listBookings(user, eventId);
  }

  @Get(':id')
  @ApiGetBookingDoc()
  getOne(@CurrentUser() user: SessionData, @Param('id') id: string) {
    return this.bookings.getBookingById(user, id);
  }

  @Post(':id/cancel')
  @Roles(UserRole.CUSTOMER)
  @HttpCode(HttpStatus.OK)
  @ApiCancelBookingDoc()
  cancel(
    @CurrentUser() user: SessionData,
    @Param('id') id: string,
    @Body() dto: CancelBookingDto,
  ) {
    return this.bookings.cancelSeats(user, id, dto);
  }
}
