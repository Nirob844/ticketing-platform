import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { BookingStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { SessionData } from '../auth';
import {
  BookingListQueryDto,
  OptionalDateRangeQueryDto,
} from './dto/booking-list-query.dto';
import { DateRangeQueryDto } from './dto/date-range.dto';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 366;

interface KeysetCursor {
  createdAt: string;
  id: string;
}

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  private async resolveOwnedEvent(organizer: SessionData, eventIdOrSlug: string) {
    const where = UUID_REGEX.test(eventIdOrSlug)
      ? { id: eventIdOrSlug }
      : { slug: eventIdOrSlug };
    const event = await this.prisma.event.findFirst({
      where,
      select: { id: true, slug: true, title: true, organizerId: true, timezone: true },
    });

    // Organizers can view reports ONLY for their own events (Part E)
    if (!event || event.organizerId !== organizer.userId) {
      throw new NotFoundException({ code: 'EVENT_NOT_FOUND', message: 'Event not found.' });
    }
    return event;
  }

  private parseDhakaDateRange(dto: DateRangeQueryDto): {
    startDate: string;
    endDate: string;
    utcStart: Date;
    utcEndExclusive: Date;
  } {
    const utcStart = new Date(`${dto.startDate}T00:00:00+06:00`);
    const utcEndStart = new Date(`${dto.endDate}T00:00:00+06:00`);
    if (Number.isNaN(utcStart.getTime()) || Number.isNaN(utcEndStart.getTime())) {
      throw new BadRequestException({
        code: 'INVALID_DATE_RANGE',
        message: 'startDate and endDate must be valid YYYY-MM-DD dates.',
      });
    }
    if (utcEndStart.getTime() < utcStart.getTime()) {
      throw new BadRequestException({
        code: 'INVALID_DATE_RANGE',
        message: 'endDate must be on or after startDate.',
      });
    }
    const daySpan = Math.round((utcEndStart.getTime() - utcStart.getTime()) / MS_PER_DAY) + 1;
    if (daySpan > MAX_RANGE_DAYS) {
      throw new BadRequestException({
        code: 'DATE_RANGE_TOO_LARGE',
        message: `Date range cannot exceed ${MAX_RANGE_DAYS} days.`,
      });
    }

    return {
      startDate: dto.startDate,
      endDate: dto.endDate,
      utcStart,
      utcEndExclusive: new Date(utcEndStart.getTime() + MS_PER_DAY),
    };
  }

  private decodeCursor(raw?: string): KeysetCursor | null {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<KeysetCursor>;
      if (
        typeof parsed.createdAt !== 'string' ||
        Number.isNaN(new Date(parsed.createdAt).getTime()) ||
        typeof parsed.id !== 'string' ||
        !UUID_REGEX.test(parsed.id)
      ) {
        throw new Error('Invalid cursor fields');
      }
      return { createdAt: parsed.createdAt, id: parsed.id };
    } catch {
      throw new BadRequestException({
        code: 'INVALID_CURSOR',
        message: 'Pagination cursor is invalid.',
      });
    }
  }

  private encodeCursor(cursor: KeysetCursor): string {
    return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
  }

  /**
   * Report 1: Daily revenue (payable) and booking count per Asia/Dhaka business day,
   * including zero-sales days via generate_series.
   * Filters strictly on paid_at IS NOT NULL with pre-converted UTC range bounds so PostgreSQL
   * uses idx_bookings_event_paid_at_covering (Index-Only Scan on 200k rows).
   */
  async getDailyRevenue(organizer: SessionData, eventIdOrSlug: string, query: DateRangeQueryDto) {
    const event = await this.resolveOwnedEvent(organizer, eventIdOrSlug);
    const { startDate, endDate, utcStart, utcEndExclusive } = this.parseDhakaDateRange(query);

    const rows = await this.prisma.$queryRaw<
      Array<{ date: string; booking_count: number; revenue_poisha: number }>
    >`
      WITH days AS (
        SELECT d::date AS business_date
        FROM generate_series(${startDate}::date, ${endDate}::date, interval '1 day') AS d
      ),
      daily AS (
        SELECT
          (b.paid_at AT TIME ZONE 'Asia/Dhaka')::date AS business_date,
          COUNT(*)::int AS booking_count,
          COALESCE(SUM(b.payable_poisha), 0)::double precision AS revenue_poisha
        FROM bookings b
        WHERE b.event_id = ${event.id}::uuid
          AND b.paid_at IS NOT NULL
          AND b.paid_at >= ${utcStart}
          AND b.paid_at < ${utcEndExclusive}
        GROUP BY 1
      )
      SELECT
        to_char(days.business_date, 'YYYY-MM-DD') AS date,
        COALESCE(daily.booking_count, 0)::int AS booking_count,
        COALESCE(daily.revenue_poisha, 0)::double precision AS revenue_poisha
      FROM days
      LEFT JOIN daily ON daily.business_date = days.business_date
      ORDER BY days.business_date ASC
    `;

    let totalBookings = 0;
    let totalRevenuePoisha = 0;

    const days = rows.map((r) => {
      totalBookings += r.booking_count;
      totalRevenuePoisha += r.revenue_poisha;
      return {
        date: r.date,
        bookings: r.booking_count,
        revenuePoisha: r.revenue_poisha,
        revenueBdt: Math.round(r.revenue_poisha / 100),
      };
    });

    return {
      event: { id: event.id, slug: event.slug, title: event.title, timezone: 'Asia/Dhaka' },
      range: { startDate, endDate },
      totals: {
        bookings: totalBookings,
        revenuePoisha: totalRevenuePoisha,
        revenueBdt: Math.round(totalRevenuePoisha / 100),
      },
      days,
    };
  }

  /**
   * Report 2: Seats sold and occupancy per section, plus refunds paid (single SQL query).
   * Sums event_rows.seat_count instead of scanning 250k seat rows, and leverages
   * idx_booking_seats_event_cancelled_at for date-ranged refund totals.
   */
  async getSectionOccupancy(
    organizer: SessionData,
    eventIdOrSlug: string,
    query: OptionalDateRangeQueryDto,
  ) {
    const event = await this.resolveOwnedEvent(organizer, eventIdOrSlug);

    let utcStart: Date | null = null;
    let utcEndExclusive: Date | null = null;
    if (query.startDate && query.endDate) {
      const parsed = this.parseDhakaDateRange({
        startDate: query.startDate,
        endDate: query.endDate,
      });
      utcStart = parsed.utcStart;
      utcEndExclusive = parsed.utcEndExclusive;
    }

    const refundRangeClause =
      utcStart && utcEndExclusive
        ? Prisma.sql`AND bs.cancelled_at >= ${utcStart} AND bs.cancelled_at < ${utcEndExclusive}`
        : Prisma.empty;

    const rows = await this.prisma.$queryRaw<
      Array<{
        section_id: string;
        code: string;
        name: string;
        price_poisha: number;
        total_seats: number;
        seats_sold: number;
        refund_count: number;
        refund_poisha: number;
      }>
    >`
      WITH capacities AS (
        SELECT er.section_id, COALESCE(SUM(er.seat_count), 0)::int AS total_seats
        FROM event_rows er
        WHERE er.event_id = ${event.id}::uuid
        GROUP BY er.section_id
      ),
      sold AS (
        SELECT bs.section_id, COUNT(*)::int AS seats_sold
        FROM booking_seats bs
        WHERE bs.event_id = ${event.id}::uuid
          AND bs.status = 'PAID'
        GROUP BY bs.section_id
      ),
      refunds AS (
        SELECT
          bs.section_id,
          COUNT(*)::int AS refund_count,
          COALESCE(SUM(bs.refund_poisha), 0)::double precision AS refund_poisha
        FROM booking_seats bs
        WHERE bs.event_id = ${event.id}::uuid
          AND bs.cancelled_at IS NOT NULL
          ${refundRangeClause}
        GROUP BY bs.section_id
      )
      SELECT
        es.id AS section_id,
        es.code,
        es.name,
        es.price_poisha,
        COALESCE(c.total_seats, 0)::int AS total_seats,
        COALESCE(s.seats_sold, 0)::int AS seats_sold,
        COALESCE(r.refund_count, 0)::int AS refund_count,
        COALESCE(r.refund_poisha, 0)::double precision AS refund_poisha
      FROM event_sections es
      LEFT JOIN capacities c ON c.section_id = es.id
      LEFT JOIN sold s ON s.section_id = es.id
      LEFT JOIN refunds r ON r.section_id = es.id
      WHERE es.event_id = ${event.id}::uuid
      ORDER BY es.display_order ASC
    `;

    let totalSeats = 0;
    let totalSold = 0;
    let totalRefundCount = 0;
    let totalRefundPoisha = 0;

    const sections = rows.map((r) => {
      totalSeats += r.total_seats;
      totalSold += r.seats_sold;
      totalRefundCount += r.refund_count;
      totalRefundPoisha += r.refund_poisha;
      const occupancyPercent =
        r.total_seats > 0 ? Number(((r.seats_sold / r.total_seats) * 100).toFixed(2)) : 0;
      return {
        sectionId: r.section_id,
        code: r.code,
        name: r.name,
        pricePoisha: r.price_poisha,
        totalSeats: r.total_seats,
        seatsSold: r.seats_sold,
        occupancyPercent,
        refundsPaidCount: r.refund_count,
        refundsPaidPoisha: r.refund_poisha,
      };
    });

    return {
      event: { id: event.id, slug: event.slug, title: event.title },
      refundRange:
        query.startDate && query.endDate
          ? { startDate: query.startDate, endDate: query.endDate }
          : null,
      totals: {
        totalSeats,
        seatsSold: totalSold,
        occupancyPercent:
          totalSeats > 0 ? Number(((totalSold / totalSeats) * 100).toFixed(2)) : 0,
        refundsPaidCount: totalRefundCount,
        refundsPaidPoisha: totalRefundPoisha,
      },
      sections,
    };
  }

  /**
   * Report 3: Booking list with pg_trgm ILIKE email search, status/date filters,
   * and keyset cursor pagination on (created_at DESC, id DESC).
   * Constant SQL query count regardless of limit (10 vs 100 rows — zero N+1).
   */
  async listEventBookings(
    organizer: SessionData,
    eventIdOrSlug: string,
    query: BookingListQueryDto,
  ) {
    const event = await this.resolveOwnedEvent(organizer, eventIdOrSlug);
    const limit = query.limit ?? 25;
    const cursor = this.decodeCursor(query.cursor);

    const conditions: Prisma.Sql[] = [Prisma.sql`b.event_id = ${event.id}::uuid`];

    if (query.status) {
      conditions.push(Prisma.sql`b.status = ${query.status}::"BookingStatus"`);
    }

    if (query.search?.trim()) {
      const pattern = `%${query.search.trim()}%`;
      conditions.push(Prisma.sql`b.customer_email ILIKE ${pattern}`);
    }

    if (query.startDate && query.endDate) {
      const { utcStart, utcEndExclusive } = this.parseDhakaDateRange({
        startDate: query.startDate,
        endDate: query.endDate,
      });
      conditions.push(Prisma.sql`b.created_at >= ${utcStart} AND b.created_at < ${utcEndExclusive}`);
    } else if (query.startDate) {
      const utcStart = new Date(`${query.startDate}T00:00:00+06:00`);
      conditions.push(Prisma.sql`b.created_at >= ${utcStart}`);
    } else if (query.endDate) {
      const utcEndExclusive = new Date(new Date(`${query.endDate}T00:00:00+06:00`).getTime() + MS_PER_DAY);
      conditions.push(Prisma.sql`b.created_at < ${utcEndExclusive}`);
    }

    if (cursor) {
      const cursorDate = new Date(cursor.createdAt);
      conditions.push(
        Prisma.sql`(b.created_at, b.id) < (${cursorDate}, ${cursor.id}::uuid)`,
      );
    }

    const whereSql = Prisma.join(conditions, ' AND ');
    const fetchLimit = limit + 1;

    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string;
        payment_ref: string;
        customer_email: string;
        status: BookingStatus;
        seat_count: number;
        payable_poisha: number;
        payable_bdt: number;
        total_refunded_poisha: number;
        failure_reason: string | null;
        paid_at: Date | null;
        created_at: Date;
      }>
    >`
      SELECT
        b.id,
        b.payment_ref,
        b.customer_email,
        b.status,
        b.seat_count,
        b.payable_poisha,
        b.payable_bdt,
        b.total_refunded_poisha,
        b.failure_reason,
        b.paid_at,
        b.created_at
      FROM bookings b
      WHERE ${whereSql}
      ORDER BY b.created_at DESC, b.id DESC
      LIMIT ${fetchLimit}
    `;

    const hasNextPage = rows.length > limit;
    const pageRows = hasNextPage ? rows.slice(0, limit) : rows;
    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor =
      hasNextPage && lastRow
        ? this.encodeCursor({
            createdAt: lastRow.created_at.toISOString(),
            id: lastRow.id,
          })
        : null;

    return {
      event: { id: event.id, slug: event.slug, title: event.title },
      pagination: {
        limit,
        hasNextPage,
        nextCursor,
      },
      bookings: pageRows.map((r) => ({
        id: r.id,
        paymentRef: r.payment_ref,
        customerEmail: r.customer_email,
        status: r.status,
        seatCount: r.seat_count,
        payablePoisha: r.payable_poisha,
        payableBdt: r.payable_bdt,
        totalRefundedPoisha: r.total_refunded_poisha,
        failureReason: r.failure_reason,
        paidAt: r.paid_at?.toISOString() ?? null,
        createdAt: r.created_at.toISOString(),
      })),
    };
  }
}
