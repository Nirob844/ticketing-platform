import { Injectable, NotFoundException } from '@nestjs/common';
import { ClockService } from '../../common/clock/clock.service';
import { PrismaService } from '../../common/prisma/prisma.service';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class EventsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
  ) {}

  private async resolveEvent(eventIdOrSlug: string) {
    const where = UUID_REGEX.test(eventIdOrSlug)
      ? { id: eventIdOrSlug }
      : { slug: eventIdOrSlug };
    const event = await this.prisma.event.findFirst({
      where,
      include: {
        venue: true,
        pricingConfig: true,
        promotions: {
          where: { active: true },
          orderBy: { tieBreakPriority: 'asc' },
        },
        sections: { orderBy: { displayOrder: 'asc' } },
      },
    });
    if (!event) {
      throw new NotFoundException('Event not found');
    }
    return event;
  }

  async listEvents() {
    const events = await this.prisma.event.findMany({
      where: { isTestEvent: false, status: 'PUBLISHED' },
      orderBy: { startsAt: 'asc' },
      include: {
        venue: true,
        sections: {
          orderBy: { displayOrder: 'asc' },
          select: { id: true, code: true, name: true, pricePoisha: true, displayOrder: true },
        },
      },
    });

    return {
      serverTime: this.clock.now().toISOString(),
      events: events.map((e) => ({
        id: e.id,
        slug: e.slug,
        title: e.title,
        description: e.description,
        startsAt: e.startsAt.toISOString(),
        timezone: e.timezone,
        maxSeatsPerBooking: e.maxSeatsPerBooking,
        holdDurationSeconds: e.holdDurationSeconds,
        venue: {
          id: e.venue.id,
          name: e.venue.name,
          city: e.venue.city,
          timezone: e.venue.timezone,
        },
        sections: e.sections,
      })),
    };
  }

  async getEventSeats(eventIdOrSlug: string, currentUserId?: string) {
    const now = this.clock.now();
    const event = await this.resolveEvent(eventIdOrSlug);

    const rows = await this.prisma.eventRow.findMany({
      where: { eventId: event.id },
      orderBy: { displayOrder: 'asc' },
      include: {
        seats: { orderBy: { seatNumber: 'asc' } },
      },
    });

    // Inline expiry derivation (TC-14): expired HELD rows (hold_expires_at <= server_now)
    // are excluded here so they appear AVAILABLE immediately even if the worker is stopped.
    const activeAllocations = await this.prisma.$queryRaw<
      Array<{
        seat_id: string;
        status: 'HELD' | 'PAID';
        customer_id: string;
        hold_expires_at: Date;
      }>
    >`
      SELECT bs.seat_id, bs.status, b.customer_id, b.hold_expires_at
      FROM booking_seats bs
      INNER JOIN bookings b ON b.id = bs.booking_id
      WHERE bs.event_id = ${event.id}::uuid
        AND (
          bs.status = 'PAID'
          OR (bs.status = 'HELD' AND b.hold_expires_at > ${now})
        )
    `;

    const allocBySeat = new Map(activeAllocations.map((a) => [a.seat_id, a]));
    const rowsBySection = new Map<string, typeof rows>();
    for (const r of rows) {
      const list = rowsBySection.get(r.sectionId) ?? [];
      list.push(r);
      rowsBySection.set(r.sectionId, list);
    }

    return {
      serverTime: now.toISOString(),
      currentSeq: event.currentSeq,
      event: {
        id: event.id,
        slug: event.slug,
        title: event.title,
        description: event.description,
        startsAt: event.startsAt.toISOString(),
        timezone: event.timezone,
        maxSeatsPerBooking: event.maxSeatsPerBooking,
        holdDurationSeconds: event.holdDurationSeconds,
        venue: {
          id: event.venue.id,
          name: event.venue.name,
          city: event.venue.city,
        },
        pricingConfig: event.pricingConfig
          ? {
              currency: event.pricingConfig.currency,
              subunitsPerUnit: event.pricingConfig.subunitsPerUnit,
              serviceFeeBps: event.pricingConfig.serviceFeeBps,
              serviceFeeMinPoisha: event.pricingConfig.serviceFeeMinPoisha,
              serviceFeeMaxPoisha: event.pricingConfig.serviceFeeMaxPoisha,
              vatBps: event.pricingConfig.vatBps,
              payableRoundingUnitPoisha: event.pricingConfig.payableRoundingUnitPoisha,
              refundTiers: event.pricingConfig.refundTiersJson,
            }
          : null,
        promotions: event.promotions.map((p) => ({
          code: p.code,
          name: p.name,
          scope: p.scope,
          percentageBps: p.percentageBps,
          applicableSectionCodes: p.applicableSectionCodes,
          minSeats: p.minSeats,
          minSubtotalPoisha: p.minSubtotalPoisha,
          maxDiscountPoisha: p.maxDiscountPoisha,
          requiresCoupon: p.couponCode !== null,
          validFrom: p.validFrom?.toISOString() ?? null,
          validUntil: p.validUntil?.toISOString() ?? null,
        })),
      },
      sections: event.sections.map((sec) => {
        const secRows = rowsBySection.get(sec.id) ?? [];
        return {
          id: sec.id,
          code: sec.code,
          name: sec.name,
          pricePoisha: sec.pricePoisha,
          rows: secRows.map((row) => ({
            id: row.id,
            rowLabel: row.rowLabel,
            seatCount: row.seatCount,
            seats: row.seats.map((seat) => {
              const alloc = allocBySeat.get(seat.id);
              const isMine = Boolean(alloc && currentUserId && alloc.customer_id === currentUserId);
              return {
                id: seat.id,
                seatCode: seat.seatCode,
                seatNumber: seat.seatNumber,
                status: alloc ? alloc.status : 'AVAILABLE',
                heldByMe: isMine && alloc?.status === 'HELD',
                holdExpiresAt:
                  isMine && alloc?.status === 'HELD' ? alloc.hold_expires_at.toISOString() : null,
              };
            }),
          })),
        };
      }),
    };
  }

  /**
   * Delta catch-up endpoint for reconnecting WebSocket clients (D6, TC-21).
   * Strips internal bookingId so one customer's booking ID never leaks to other browsers.
   */
  async getSeatEventsSince(eventIdOrSlug: string, afterSeq = 0) {
    const event = await this.resolveEvent(eventIdOrSlug);
    const safeAfterSeq = Number.isInteger(afterSeq) && afterSeq >= 0 ? afterSeq : 0;

    const MAX_DELTA_BATCH = 500;
    const gap = event.currentSeq - safeAfterSeq;
    if (gap > MAX_DELTA_BATCH) {
      return {
        eventId: event.id,
        currentSeq: event.currentSeq,
        requiresSnapshot: true,
        events: [],
      };
    }

    const deltas = await this.prisma.seatStateEvent.findMany({
      where: {
        eventId: event.id,
        seq: { gt: safeAfterSeq },
      },
      orderBy: { seq: 'asc' },
    });

    return {
      eventId: event.id,
      currentSeq: event.currentSeq,
      requiresSnapshot: false,
      events: deltas.map((d) => {
        const rawChanges = Array.isArray(d.changes) ? d.changes : [];
        return {
          eventId: d.eventId,
          seq: d.seq,
          reason: d.reason,
          createdAt: d.createdAt.toISOString(),
          changes: rawChanges.map((item) => {
            const c = item as Record<string, unknown>;
            return {
              seatId: c.seatId,
              seatCode: c.seatCode,
              rowId: c.rowId,
              sectionId: c.sectionId,
              status: c.status,
            };
          }),
        };
      }),
    };
  }
}
