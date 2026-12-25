import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { BookingSeatStatus, BookingStatus, EventStatus, UserRole } from '@prisma/client';
import { randomUUID } from 'crypto';
import { ClockService } from '../../src/common/clock/clock.service';
import { SeatEventBusService } from '../../src/common/events-bus/seat-event-bus.service';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { SessionData } from '../../src/modules/auth';
import { EventsService } from '../../src/modules/events/events.service';
import { HoldsService } from '../../src/modules/holds/holds.service';

const DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://ticketing:ticketing_dev_password@localhost:5433/ticketing?schema=public';

process.env.DATABASE_URL = DB_URL;

describe('Holds real-PostgreSQL concurrency & expiry (TC-05, TC-06, TC-07, TC-14, TC-15)', () => {
  let prisma: PrismaService;
  let clock: ClockService;
  let holds: HoldsService;
  let events: EventsService;
  let eventId: string;
  let customers: SessionData[];

  const BASE_TIME = new Date('2026-12-30T10:00:00.000Z');

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();

    clock = new ClockService();
    clock.setFixed(BASE_TIME);

    const noopRateLimiter = { assertAllowed: async () => undefined };
    const seatBus = new SeatEventBusService();
    holds = new HoldsService(prisma, clock, noopRateLimiter as never, seatBus);
    events = new EventsService(prisma, clock);

    const org = await prisma.user.create({
      data: {
        email: `org-conc-${randomUUID().slice(0, 8)}@test.local`,
        fullName: 'Concurrency Organizer',
        passwordHash: 'test:hash',
        role: UserRole.ORGANIZER,
      },
    });

    const venue = await prisma.venue.create({
      data: { name: 'Concurrency Hall', city: 'Dhaka', timezone: 'Asia/Dhaka' },
    });

    const event = await prisma.event.create({
      data: {
        venueId: venue.id,
        organizerId: org.id,
        slug: `conc-test-${randomUUID().slice(0, 8)}`,
        title: 'Concurrency Test Event',
        startsAt: new Date('2027-01-15T13:00:00.000Z'),
        maxSeatsPerBooking: 6,
        holdDurationSeconds: 480,
        status: EventStatus.PUBLISHED,
        isTestEvent: true,
      },
    });
    eventId = event.id;

    await prisma.eventPricingConfig.create({
      data: {
        eventId,
        currency: 'BDT',
        subunitsPerUnit: 100,
        serviceFeeBps: 250,
        serviceFeeMinPoisha: 4000,
        serviceFeeMaxPoisha: 15000,
        vatBps: 500,
        payableRoundingUnitPoisha: 100,
        refundTiersJson: [
          { minHoursBefore: 72, rateBps: 9000 },
          { minHoursBefore: 24, rateBps: 5000 },
          { minHoursBefore: 0, rateBps: 0 },
        ],
      },
    });

    const gold = await prisma.eventSection.create({
      data: {
        eventId,
        code: 'GOLD',
        name: 'Gold',
        pricePoisha: 225000,
        displayOrder: 1,
      },
    });

    for (const [idx, label] of ['C', 'E'].entries()) {
      const row = await prisma.eventRow.create({
        data: {
          eventId,
          sectionId: gold.id,
          rowLabel: label,
          seatCount: 12,
          displayOrder: idx + 1,
        },
      });
      await prisma.seat.createMany({
        data: Array.from({ length: 12 }, (_, i) => ({
          eventId,
          sectionId: gold.id,
          rowId: row.id,
          seatCode: `${label}-${i + 1}`,
          seatNumber: i + 1,
          displayOrder: i + 1,
        })),
      });
    }

    customers = [];
    for (let i = 0; i < 50; i += 1) {
      const u = await prisma.user.create({
        data: {
          email: `cust-${i}-${randomUUID().slice(0, 6)}@test.local`,
          fullName: `Customer ${i}`,
          passwordHash: 'test:hash',
          role: UserRole.CUSTOMER,
        },
      });
      customers.push({
        userId: u.id,
        email: u.email,
        fullName: u.fullName,
        role: u.role,
        createdAt: BASE_TIME.toISOString(),
      });
    }
  });

  async function resetEventBookings(): Promise<void> {
    clock.setFixed(BASE_TIME);
    await prisma.idempotencyKey.deleteMany({
      where: { userId: { in: customers.map((c) => c.userId) } },
    });
    await prisma.booking.deleteMany({ where: { eventId } });
    await prisma.seatStateEvent.deleteMany({ where: { eventId } });
    await prisma.event.update({ where: { id: eventId }, data: { currentSeq: 0 } });
  }

  afterAll(async () => {
    if (eventId) {
      const ev = await prisma.event.findUnique({ where: { id: eventId } });
      await prisma.idempotencyKey.deleteMany({
        where: { userId: { in: customers.map((c) => c.userId) } },
      });
      await prisma.booking.deleteMany({ where: { eventId } });
      await prisma.event.deleteMany({ where: { id: eventId } });
      if (ev) {
        await prisma.venue.deleteMany({ where: { id: ev.venueId } });
        await prisma.user.deleteMany({ where: { id: ev.organizerId } });
      }
      await prisma.user.deleteMany({
        where: { id: { in: customers.map((c) => c.userId) } },
      });
    }
    await prisma.$disconnect();
  });

  it('TC-05: 50 parallel holds for C-1, C-2 -> exactly 1 succeeds, 49 get 409 listing C-1, C-2', async () => {
    await resetEventBookings();

    const outcomes = await Promise.allSettled(
      customers.map((user) =>
        holds.createHold(user, { eventId, seatCodes: ['C-1', 'C-2'] }, undefined, {
          skipRateLimit: true,
        }),
      ),
    );

    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
    const rejected = outcomes.filter((o) => o.status === 'rejected') as PromiseRejectedResult[];

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(49);

    for (const r of rejected) {
      expect(r.reason).toBeInstanceOf(ConflictException);
      const body = (r.reason as ConflictException).getResponse() as { seats: string[] };
      expect(body.seats).toEqual(['C-1', 'C-2']);
    }

    const activeCount = await prisma.bookingSeat.count({
      where: { eventId, status: { in: [BookingSeatStatus.HELD, BookingSeatStatus.PAID] } },
    });
    expect(activeCount).toBe(2);
  });

  it('TC-06: parallel E-1,E-2 and E-4,E-5 (20x) -> exactly 1 succeeds each time; E-3 never lonely', async () => {
    for (let iter = 0; iter < 20; iter += 1) {
      await resetEventBookings();

      const outcomes = await Promise.allSettled([
        holds.createHold(customers[0], { eventId, seatCodes: ['E-1', 'E-2'] }, undefined, {
          skipRateLimit: true,
        }),
        holds.createHold(customers[1], { eventId, seatCodes: ['E-4', 'E-5'] }, undefined, {
          skipRateLimit: true,
        }),
      ]);

      const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
      const rejected = outcomes.filter((o) => o.status === 'rejected') as PromiseRejectedResult[];

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(UnprocessableEntityException);

      const errBody = (rejected[0].reason as UnprocessableEntityException).getResponse() as {
        violations: Array<{ rule_id: string; seats: string[] }>;
      };
      expect(errBody.violations.some((v) => v.seats.includes('E-3'))).toBe(true);
    }
  });

  it('TC-07: parallel opposite seat orders [C-1,C-2,C-3] vs [C-3,C-2,C-1] (20x) -> no deadlock, 1 win', async () => {
    for (let iter = 0; iter < 20; iter += 1) {
      await resetEventBookings();

      const outcomes = await Promise.allSettled([
        holds.createHold(
          customers[0],
          { eventId, seatCodes: ['C-1', 'C-2', 'C-3'] },
          undefined,
          { skipRateLimit: true },
        ),
        holds.createHold(
          customers[1],
          { eventId, seatCodes: ['C-3', 'C-2', 'C-1'] },
          undefined,
          { skipRateLimit: true },
        ),
      ]);

      const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
      const rejected = outcomes.filter((o) => o.status === 'rejected') as PromiseRejectedResult[];

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    }
  });

  it('TC-14: expired hold is AVAILABLE in GET /events/:id/seats and immediately holdable with worker stopped', async () => {
    await resetEventBookings();

    const first = await holds.createHold(
      customers[0],
      { eventId, seatCodes: ['C-1', 'C-2'] },
      undefined,
      { skipRateLimit: true },
    );
    expect(first.statusCode).toBe(201);

    clock.advanceMs(480_000); // exactly 8:00 later, worker stopped

    const mapAfterExpiry = await events.getEventSeats(eventId, customers[1].userId);
    const c1Seat = mapAfterExpiry.sections[0].rows[0].seats.find((s) => s.seatCode === 'C-1');
    expect(c1Seat?.status).toBe('AVAILABLE');

    const second = await holds.createHold(
      customers[1],
      { eventId, seatCodes: ['C-1', 'C-2'] },
      undefined,
      { skipRateLimit: true },
    );
    expect(second.statusCode).toBe(201);
    expect(second.body.bookingId).not.toBe(first.body.bookingId);

    const oldBooking = await prisma.booking.findUnique({
      where: { id: first.body.bookingId as string },
    });
    expect(oldBooking?.status).toBe(BookingStatus.EXPIRED);
  });

  it('TC-15: parallel double-click with same Idempotency-Key returns one identical hold', async () => {
    await resetEventBookings();
    const idemKey = `idem-${randomUUID()}`;

    const [r1, r2] = await Promise.all([
      holds.createHold(customers[0], { eventId, seatCodes: ['C-1', 'C-2'] }, idemKey, {
        skipRateLimit: true,
      }),
      holds.createHold(customers[0], { eventId, seatCodes: ['C-1', 'C-2'] }, idemKey, {
        skipRateLimit: true,
      }),
    ]);

    expect(r1.statusCode).toBe(201);
    expect(r2.statusCode).toBe(201);
    expect(r1.body).toEqual(r2.body);

    const bookingCount = await prisma.booking.count({ where: { eventId } });
    expect(bookingCount).toBe(1);

    await expect(
      holds.createHold(customers[0], { eventId, seatCodes: ['C-3', 'C-4'] }, idemKey, {
        skipRateLimit: true,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
