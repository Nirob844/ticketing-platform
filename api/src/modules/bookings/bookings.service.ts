import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BookingSeatStatus,
  BookingStatus,
  Prisma,
  TicketStatus,
  UserRole,
} from '@prisma/client';
import { ClockService } from '../../common/clock/clock.service';
import { SeatEventBusService } from '../../common/events-bus/seat-event-bus.service';
import { SeatChangeItem, SeatStateEventPayload } from '../../common/events-bus/seat-event.types';
import { PrismaService } from '../../common/prisma/prisma.service';
import { SessionData } from '../auth';
import { RefundTier, calculateSeatRefund } from '../pricing';
import { CancelBookingDto } from './dto/cancel-booking.dto';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CANCELLABLE_BOOKING_STATES: BookingStatus[] = [
  BookingStatus.PAID,
  BookingStatus.PARTIALLY_REFUNDED,
];

@Injectable()
export class BookingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly seatEventBus: SeatEventBusService,
  ) {}

  private assertUuid(id: string): void {
    if (!UUID_REGEX.test(id)) {
      throw new NotFoundException({ code: 'BOOKING_NOT_FOUND', message: 'Booking not found.' });
    }
  }

  async listBookings(user: SessionData, eventIdFilter?: string) {
    const now = this.clock.now();
    const where: Prisma.BookingWhereInput =
      user.role === UserRole.ORGANIZER
        ? {
            event: {
              organizerId: user.userId,
              ...(eventIdFilter && UUID_REGEX.test(eventIdFilter) ? { id: eventIdFilter } : {}),
            },
          }
        : {
            customerId: user.userId,
            ...(eventIdFilter && UUID_REGEX.test(eventIdFilter) ? { eventId: eventIdFilter } : {}),
          };

    const bookings = await this.prisma.booking.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
      include: {
        event: {
          select: {
            id: true,
            slug: true,
            title: true,
            startsAt: true,
            timezone: true,
          },
        },
        seats: {
          orderBy: { seatCode: 'asc' },
          select: {
            id: true,
            seatCode: true,
            status: true,
            netPricePoisha: true,
            refundPoisha: true,
            refundRateBps: true,
            cancelledAt: true,
          },
        },
        tickets: {
          select: {
            id: true,
            ticketCode: true,
            status: true,
            issuedAt: true,
            voidedAt: true,
            seatId: true,
          },
        },
      },
    });

    return {
      serverTime: now.toISOString(),
      bookings: bookings.map((b) => ({
        id: b.id,
        eventId: b.eventId,
        paymentRef: b.paymentRef,
        status: b.status === BookingStatus.HELD && b.holdExpiresAt <= now ? BookingStatus.EXPIRED : b.status,
        couponCode: b.couponCode,
        seatCount: b.seatCount,
        grossPoisha: b.grossPoisha,
        earlyBirdDiscountPoisha: b.earlyBirdDiscountPoisha,
        subtotalPoisha: b.subtotalPoisha,
        bookingDiscountCode: b.bookingDiscountCode,
        bookingDiscountPoisha: b.bookingDiscountPoisha,
        serviceFeePoisha: b.serviceFeePoisha,
        vatPoisha: b.vatPoisha,
        payablePoisha: b.payablePoisha,
        payableBdt: b.payableBdt,
        totalRefundedPoisha: b.totalRefundedPoisha,
        failureReason: b.failureReason,
        holdExpiresAt: b.holdExpiresAt.toISOString(),
        paidAt: b.paidAt?.toISOString() ?? null,
        cancelledAt: b.cancelledAt?.toISOString() ?? null,
        createdAt: b.createdAt.toISOString(),
        event: {
          ...b.event,
          startsAt: b.event.startsAt.toISOString(),
        },
        seats: b.seats.map((s) => ({
          ...s,
          cancelledAt: s.cancelledAt?.toISOString() ?? null,
        })),
        tickets: b.tickets.map((t) => ({
          ...t,
          issuedAt: t.issuedAt.toISOString(),
          voidedAt: t.voidedAt?.toISOString() ?? null,
        })),
      })),
    };
  }

  async getBookingById(user: SessionData, bookingId: string) {
    this.assertUuid(bookingId);
    const now = this.clock.now();

    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: {
        event: {
          include: {
            venue: { select: { id: true, name: true, city: true } },
            pricingConfig: { select: { refundTiersJson: true, currency: true } },
          },
        },
        seats: {
          orderBy: { seatCode: 'asc' },
          include: {
            section: { select: { code: true, name: true } },
          },
        },
        tickets: {
          orderBy: { ticketCode: 'asc' },
          select: {
            id: true,
            bookingSeatId: true,
            seatId: true,
            ticketCode: true,
            status: true,
            issuedAt: true,
            voidedAt: true,
          },
        },
      },
    });

    if (!booking) {
      throw new NotFoundException({ code: 'BOOKING_NOT_FOUND', message: 'Booking not found.' });
    }

    // Ownership enforcement (TC-20): return 404 (not 403) so IDs cannot be probed
    const isOwner =
      user.role === UserRole.ORGANIZER
        ? booking.event.organizerId === user.userId
        : booking.customerId === user.userId;

    if (!isOwner) {
      throw new NotFoundException({ code: 'BOOKING_NOT_FOUND', message: 'Booking not found.' });
    }

    const effectiveStatus =
      booking.status === BookingStatus.HELD && booking.holdExpiresAt <= now
        ? BookingStatus.EXPIRED
        : booking.status;

    const refundTiers = (booking.event.pricingConfig?.refundTiersJson ?? []) as unknown as RefundTier[];

    return {
      serverTime: now.toISOString(),
      booking: {
        id: booking.id,
        eventId: booking.eventId,
        customerEmail: booking.customerEmail,
        paymentRef: booking.paymentRef,
        status: effectiveStatus,
        couponCode: booking.couponCode,
        pricedAt: booking.pricedAt.toISOString(),
        holdExpiresAt: booking.holdExpiresAt.toISOString(),
        paidAt: booking.paidAt?.toISOString() ?? null,
        cancelledAt: booking.cancelledAt?.toISOString() ?? null,
        seatCount: booking.seatCount,
        grossPoisha: booking.grossPoisha,
        earlyBirdDiscountPoisha: booking.earlyBirdDiscountPoisha,
        subtotalPoisha: booking.subtotalPoisha,
        bookingDiscountCode: booking.bookingDiscountCode,
        bookingDiscountPoisha: booking.bookingDiscountPoisha,
        serviceFeePoisha: booking.serviceFeePoisha,
        vatPoisha: booking.vatPoisha,
        payablePoisha: booking.payablePoisha,
        payableBdt: booking.payableBdt,
        totalRefundedPoisha: booking.totalRefundedPoisha,
        failureReason: booking.failureReason,
        createdAt: booking.createdAt.toISOString(),
        event: {
          id: booking.event.id,
          slug: booking.event.slug,
          title: booking.event.title,
          startsAt: booking.event.startsAt.toISOString(),
          timezone: booking.event.timezone,
          venue: booking.event.venue,
          refundTiers,
        },
        seats: booking.seats.map((s) => ({
          id: s.id,
          seatId: s.seatId,
          seatCode: s.seatCode,
          sectionCode: s.section.code,
          sectionName: s.section.name,
          status: s.status,
          unitGrossPoisha: s.unitGrossPoisha,
          earlyBirdDiscountPoisha: s.earlyBirdDiscountPoisha,
          postEarlyBirdPoisha: s.postEarlyBirdPoisha,
          bookingDiscountSharePoisha: s.bookingDiscountSharePoisha,
          netPricePoisha: s.netPricePoisha,
          refundPoisha: s.refundPoisha,
          refundRateBps: s.refundRateBps,
          cancelledAt: s.cancelledAt?.toISOString() ?? null,
        })),
        tickets: booking.tickets.map((t) => ({
          ...t,
          issuedAt: t.issuedAt.toISOString(),
          voidedAt: t.voidedAt?.toISOString() ?? null,
        })),
      },
    };
  }

  async cancelSeats(user: SessionData, bookingId: string, dto: CancelBookingDto) {
    this.assertUuid(bookingId);
    const now = this.clock.now();

    const requestedCodes =
      dto.seatCodes && dto.seatCodes.length > 0
        ? [...new Set(dto.seatCodes.map((c) => c.trim().toUpperCase()).filter(Boolean))]
        : null;

    if (dto.seatCodes && dto.seatCodes.length > 0 && (!requestedCodes || requestedCodes.length === 0)) {
      throw new BadRequestException({
        code: 'EMPTY_SEATS',
        message: 'Provide at least one valid seat code to cancel.',
      });
    }

    let emittedEvent: SeatStateEventPayload | null = null;

    const result = await this.prisma.$transaction(
      async (tx) => {
        // 1. Read booking metadata first (no lock yet so we preserve lock hierarchy: event_rows -> booking)
        const meta = await tx.booking.findUnique({
          where: { id: bookingId },
          include: {
            event: {
              include: { pricingConfig: { select: { refundTiersJson: true } } },
            },
            seats: { select: { rowId: true } },
          },
        });

        if (!meta || meta.customerId !== user.userId) {
          throw new NotFoundException({ code: 'BOOKING_NOT_FOUND', message: 'Booking not found.' });
        }

        // 2. Lock sorted event_rows FIRST (same hierarchy as POST /holds & webhooks -> zero deadlocks)
        const rowIds = [...new Set(meta.seats.map((s) => s.rowId))].sort();
        if (rowIds.length > 0) {
          await tx.$queryRaw`
            SELECT id
            FROM event_rows
            WHERE event_id = ${meta.eventId}::uuid
              AND id = ANY(${rowIds}::uuid[])
            ORDER BY id
            FOR UPDATE
          `;
        }

        // 3. Lock booking row FOR UPDATE (prevents double-refund race on rapid double-click!)
        const [freshBooking] = await tx.$queryRaw<
          Array<{
            id: string;
            status: BookingStatus;
            total_refunded_poisha: number;
          }>
        >`
          SELECT id, status, total_refunded_poisha
          FROM bookings
          WHERE id = ${meta.id}::uuid
          FOR UPDATE
        `;

        if (!CANCELLABLE_BOOKING_STATES.includes(freshBooking.status)) {
          throw new ConflictException({
            code: 'BOOKING_NOT_CANCELLABLE',
            message: `Booking in status ${freshBooking.status} cannot be cancelled.`,
          });
        }

        const freshSeats = await tx.bookingSeat.findMany({
          where: { bookingId: meta.id },
          orderBy: { seatCode: 'asc' },
        });

        // 4. Select exact target PAID seats and reject already-cancelled seats (no double refund)
        let targets = freshSeats.filter((s) => s.status === BookingSeatStatus.PAID);
        if (requestedCodes) {
          const byCode = new Map(freshSeats.map((s) => [s.seatCode, s]));
          const invalid: string[] = [];
          const alreadyCancelled: string[] = [];
          const selected: typeof freshSeats = [];

          for (const code of requestedCodes) {
            const seat = byCode.get(code);
            if (!seat) {
              invalid.push(code);
            } else if (seat.status !== BookingSeatStatus.PAID) {
              alreadyCancelled.push(code);
            } else {
              selected.push(seat);
            }
          }

          if (invalid.length > 0) {
            throw new BadRequestException({
              code: 'INVALID_SEATS',
              seats: invalid,
              message: `Seat(s) do not belong to this booking: ${invalid.join(', ')}.`,
            });
          }

          if (alreadyCancelled.length > 0) {
            throw new ConflictException({
              code: 'SEATS_ALREADY_CANCELLED',
              seats: alreadyCancelled,
              message: `Seat(s) are already cancelled or not paid: ${alreadyCancelled.join(', ')}.`,
            });
          }

          targets = selected;
        }

        if (targets.length === 0) {
          throw new ConflictException({
            code: 'NO_PAID_SEATS_TO_CANCEL',
            message: 'No active PAID seats remain to cancel on this booking.',
          });
        }

        // 5. Compute tiered refund from DB policy (service fee & VAT non-refundable)
        const refundTiers = (meta.event.pricingConfig?.refundTiersJson ?? []) as unknown as RefundTier[];
        let refundTotalThisCall = 0;
        const refundedSeats: Array<{
          seatCode: string;
          netPricePoisha: number;
          refundRateBps: number;
          refundPoisha: number;
        }> = [];

        for (const seat of targets) {
          const calc = calculateSeatRefund(
            seat.netPricePoisha,
            meta.event.startsAt,
            now,
            refundTiers,
          );
          refundTotalThisCall += calc.refundPoisha;

          // Guarded update ensures each booking_seat can transition PAID -> CANCELLED only once
          const updatedCount = await tx.$executeRaw`
            UPDATE booking_seats
            SET status = 'CANCELLED',
                refund_poisha = ${calc.refundPoisha},
                refund_rate_bps = ${calc.refundRateBps},
                cancelled_at = ${now},
                released_at = ${now}
            WHERE id = ${seat.id}::uuid AND status = 'PAID'
          `;
          if (updatedCount !== 1) {
            throw new ConflictException({
              code: 'SEATS_ALREADY_CANCELLED',
              seats: [seat.seatCode],
              message: `Seat ${seat.seatCode} was already cancelled.`,
            });
          }

          refundedSeats.push({
            seatCode: seat.seatCode,
            netPricePoisha: seat.netPricePoisha,
            refundRateBps: calc.refundRateBps,
            refundPoisha: calc.refundPoisha,
          });
        }

        // 6. Never delete tickets — mark VOID with voidedAt for audit trail
        const targetBookingSeatIds = targets.map((s) => s.id);
        await tx.ticket.updateMany({
          where: {
            bookingSeatId: { in: targetBookingSeatIds },
            status: TicketStatus.ACTIVE,
          },
          data: {
            status: TicketStatus.VOID,
            voidedAt: now,
          },
        });

        // 7. Update booking aggregate status & total refunded
        const remainingPaidCount = freshSeats.length - (
          freshSeats.filter((s) => s.status !== BookingSeatStatus.PAID).length + targets.length
        );
        const newStatus =
          remainingPaidCount === 0
            ? BookingStatus.CANCELLED
            : BookingStatus.PARTIALLY_REFUNDED;
        const newTotalRefunded = freshBooking.total_refunded_poisha + refundTotalThisCall;

        await tx.booking.update({
          where: { id: meta.id },
          data: {
            status: newStatus,
            totalRefundedPoisha: newTotalRefunded,
            cancelledAt: remainingPaidCount === 0 ? now : undefined,
            updatedAt: now,
          },
        });

        // 8. Transactional event_seq + seat_state_events (PAID -> AVAILABLE)
        const [{ current_seq: nextSeq }] = await tx.$queryRaw<Array<{ current_seq: number }>>`
          UPDATE events
          SET current_seq = current_seq + 1, updated_at = ${now}
          WHERE id = ${meta.eventId}::uuid
          RETURNING current_seq
        `;

        const changes: SeatChangeItem[] = targets.map((s) => ({
          seatId: s.seatId,
          seatCode: s.seatCode,
          rowId: s.rowId,
          sectionId: s.sectionId,
          status: 'AVAILABLE',
        }));

        await tx.seatStateEvent.create({
          data: {
            eventId: meta.eventId,
            seq: nextSeq,
            reason: 'CANCEL',
            changes: changes as unknown as Prisma.InputJsonValue,
            createdAt: now,
          },
        });

        emittedEvent = {
          eventId: meta.eventId,
          seq: nextSeq,
          reason: 'CANCEL',
          changes,
          createdAt: now.toISOString(),
        };

        return {
          bookingId: meta.id,
          status: newStatus,
          cancelledAt: now.toISOString(),
          refundPoisha: refundTotalThisCall,
          totalRefundedPoisha: newTotalRefunded,
          remainingPaidSeats: remainingPaidCount,
          seq: nextSeq,
          refundedSeats,
        };
      },
      { maxWait: 10_000, timeout: 15_000 },
    );

    if (emittedEvent) {
      this.seatEventBus.emit(emittedEvent);
    }

    return result;
  }
}
