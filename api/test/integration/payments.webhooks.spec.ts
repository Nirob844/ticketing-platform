import {
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  BookingSeatStatus,
  BookingStatus,
  EventStatus,
  TicketStatus,
  UserRole,
  WebhookVerificationStatus,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import { ClockService } from '../../src/common/clock/clock.service';
import { SeatEventBusService } from '../../src/common/events-bus/seat-event-bus.service';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { RolesGuard, SessionData } from '../../src/modules/auth';
import { BookingsService } from '../../src/modules/bookings/bookings.service';
import { HoldsService } from '../../src/modules/holds/holds.service';
import { PaymentsService } from '../../src/modules/payments/payments.service';
import { computeWebhookSignature } from '../../src/modules/payments/utils/webhook-signature.util';
import { processOutboxTicketEvent } from '../../src/worker/outbox-ticket.worker';

const DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://ticketing:ticketing_dev_password@localhost:5433/ticketing?schema=public';

const WEBHOOK_SECRET = 'whsec_fullstack_test';
process.env.DATABASE_URL = DB_URL;
process.env.PAYMENT_WEBHOOK_SECRET = WEBHOOK_SECRET;

describe('Payments, Webhooks, Outbox, Cancel & Authz (TC-16..TC-20)', () => {
  let prisma: PrismaService;
  let clock: ClockService;
  let holds: HoldsService;
  let payments: PaymentsService;
  let bookings: BookingsService;
  let eventId: string;
  let organizerId: string;
  let customerA: SessionData;
  let customerB: SessionData;

  const BASE_TIME = new Date('2026-12-30T10:00:00.000Z');
  const createdEventIds: string[] = [];

  function sign(rawBody: string, tsOverride?: number): { ts: string; sig: string } {
    const ts = String(tsOverride ?? clock.nowUnixSeconds());
    const sig = computeWebhookSignature(WEBHOOK_SECRET, ts, rawBody);
    return { ts, sig };
  }

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();

    clock = new ClockService();
    clock.setFixed(BASE_TIME);

    const noopRateLimiter = { assertAllowed: async () => undefined };
    const seatBus = new SeatEventBusService();
    holds = new HoldsService(prisma, clock, noopRateLimiter as never, seatBus);
    payments = new PaymentsService(prisma, clock, seatBus);
    bookings = new BookingsService(prisma, clock, seatBus);

    const org = await prisma.user.create({
      data: {
        email: `org-pay-${randomUUID().slice(0, 8)}@test.local`,
        fullName: 'Payments Test Organizer',
        passwordHash: 'test:hash',
        role: UserRole.ORGANIZER,
      },
    });
    organizerId = org.id;

    const uA = await prisma.user.create({
      data: {
        email: `custA-${randomUUID().slice(0, 8)}@test.local`,
        fullName: 'Customer A',
        passwordHash: 'test:hash',
        role: UserRole.CUSTOMER,
      },
    });
    const uB = await prisma.user.create({
      data: {
        email: `custB-${randomUUID().slice(0, 8)}@test.local`,
        fullName: 'Customer B',
        passwordHash: 'test:hash',
        role: UserRole.CUSTOMER,
      },
    });

    customerA = {
      userId: uA.id,
      email: uA.email,
      fullName: uA.fullName,
      role: uA.role,
      createdAt: BASE_TIME.toISOString(),
    };
    customerB = {
      userId: uB.id,
      email: uB.email,
      fullName: uB.fullName,
      role: uB.role,
      createdAt: BASE_TIME.toISOString(),
    };

    const venue = await prisma.venue.create({
      data: { name: 'Payments Test Hall', city: 'Dhaka', timezone: 'Asia/Dhaka' },
    });
    const event = await prisma.event.create({
      data: {
        venueId: venue.id,
        organizerId: org.id,
        slug: `pay-test-${randomUUID().slice(0, 8)}`,
        title: 'Payments Test Event',
        startsAt: new Date('2027-01-15T13:00:00.000Z'),
        maxSeatsPerBooking: 6,
        holdDurationSeconds: 480,
        status: EventStatus.PUBLISHED,
        isTestEvent: true,
      },
    });
    eventId = event.id;
    createdEventIds.push(eventId);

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
      data: { eventId, code: 'GOLD', name: 'Gold', pricePoisha: 225000, displayOrder: 1 },
    });
    const rowC = await prisma.eventRow.create({
      data: { eventId, sectionId: gold.id, rowLabel: 'C', seatCount: 12, displayOrder: 1 },
    });
    await prisma.seat.createMany({
      data: Array.from({ length: 12 }, (_, i) => ({
        eventId,
        sectionId: gold.id,
        rowId: rowC.id,
        seatCode: `C-${i + 1}`,
        seatNumber: i + 1,
        displayOrder: i + 1,
      })),
    });
  });

  async function resetEvent(): Promise<void> {
    clock.setFixed(BASE_TIME);
    const existingBookings = await prisma.booking.findMany({
      where: { eventId },
      select: { id: true, paymentRef: true },
    });
    const refs = existingBookings.map((b) => b.paymentRef);
    const ids = existingBookings.map((b) => b.id);

    if (refs.length > 0) {
      const logs = await prisma.webhookEvent.findMany({
        where: { paymentRef: { in: refs } },
        select: { providerEventId: true },
      });
      const providerIds = logs.map((l) => l.providerEventId).filter((x): x is string => Boolean(x));
      if (providerIds.length > 0) {
        await prisma.processedWebhookEvent.deleteMany({
          where: { providerEventId: { in: providerIds } },
        });
      }
      await prisma.webhookEvent.deleteMany({ where: { paymentRef: { in: refs } } });
    }
    if (ids.length > 0) {
      await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: ids } } });
    }
    await prisma.booking.deleteMany({ where: { eventId } });
    await prisma.seatStateEvent.deleteMany({ where: { eventId } });
    await prisma.event.update({ where: { id: eventId }, data: { currentSeq: 0 } });
  }

  afterAll(async () => {
    await resetEvent();
    for (const id of createdEventIds) {
      const ev = await prisma.event.findUnique({ where: { id } });
      await prisma.event.deleteMany({ where: { id } });
      if (ev) {
        await prisma.venue.deleteMany({ where: { id: ev.venueId } });
      }
    }
    await prisma.user.deleteMany({
      where: { id: { in: [organizerId, customerA.userId, customerB.userId] } },
    });
    await prisma.$disconnect();
  });

  it('TC-16: same payment.succeeded delivered 3x in parallel -> paid once, audited 3x, 1 ticket per seat', async () => {
    await resetEvent();

    const hold = await holds.createHold(
      customerA,
      { eventId, seatCodes: ['C-1', 'C-2'] },
      undefined,
      { skipRateLimit: true },
    );
    const paymentRef = hold.body.paymentRef as string;
    const bookingId = hold.body.bookingId as string;
    const amount = (hold.body.pricing as { payableBdt: number }).payableBdt;
    const providerEventId = `evt_tc16_${randomUUID().slice(0, 8)}`;

    const rawBody = JSON.stringify({
      event_id: providerEventId,
      type: 'payment.succeeded',
      payment_ref: paymentRef,
      amount,
    });
    const { ts, sig } = sign(rawBody);

    const results = await Promise.all([
      payments.handlePaymentWebhook(rawBody, ts, sig),
      payments.handlePaymentWebhook(rawBody, ts, sig),
      payments.handlePaymentWebhook(rawBody, ts, sig),
    ]);

    expect(results.filter((r) => r.outcome === 'BOOKING_PAID')).toHaveLength(1);
    expect(results.filter((r) => r.outcome === 'DUPLICATE_IGNORED')).toHaveLength(2);

    const auditCount = await prisma.webhookEvent.count({ where: { providerEventId } });
    expect(auditCount).toBe(3);

    const dupCount = await prisma.webhookEvent.count({
      where: { providerEventId, isDuplicate: true },
    });
    expect(dupCount).toBe(2);

    const outboxRows = await prisma.outboxEvent.findMany({ where: { aggregateId: bookingId } });
    expect(outboxRows).toHaveLength(1);

    // Run idempotent ticket job TWICE -> still strictly 1 ticket per seat (2 tickets total)
    const run1 = await processOutboxTicketEvent(prisma, outboxRows[0].id, bookingId, clock.now());
    const run2 = await processOutboxTicketEvent(prisma, outboxRows[0].id, bookingId, clock.now());
    expect(run1.createdCount).toBe(2);
    expect(run2.createdCount).toBe(0);

    const tickets = await prisma.ticket.findMany({ where: { bookingId } });
    expect(tickets).toHaveLength(2);
    expect(tickets.every((t) => t.status === TicketStatus.ACTIVE)).toBe(true);
  });

  it('TC-17: payment.failed arriving after payment.succeeded keeps booking PAID', async () => {
    await resetEvent();

    const hold = await holds.createHold(
      customerA,
      { eventId, seatCodes: ['C-1', 'C-2'] },
      undefined,
      { skipRateLimit: true },
    );
    const paymentRef = hold.body.paymentRef as string;
    const bookingId = hold.body.bookingId as string;
    const amount = (hold.body.pricing as { payableBdt: number }).payableBdt;

    const okBody = JSON.stringify({
      event_id: `evt_ok_${randomUUID().slice(0, 8)}`,
      type: 'payment.succeeded',
      payment_ref: paymentRef,
      amount,
    });
    const okSig = sign(okBody);
    await payments.handlePaymentWebhook(okBody, okSig.ts, okSig.sig);

    const failBody = JSON.stringify({
      event_id: `evt_fail_${randomUUID().slice(0, 8)}`,
      type: 'payment.failed',
      payment_ref: paymentRef,
      amount,
    });
    const failSig = sign(failBody);
    const failRes = await payments.handlePaymentWebhook(failBody, failSig.ts, failSig.sig);
    expect(failRes.outcome).toBe('IGNORED_ALREADY_CONFIRMED');

    const booking = await prisma.booking.findUnique({ where: { id: bookingId } });
    expect(booking?.status).toBe(BookingStatus.PAID);
  });

  it('TC-18: late payment after hold expired & seats sold to Customer B -> B keeps seats, A marked refund', async () => {
    await resetEvent();

    const holdA = await holds.createHold(
      customerA,
      { eventId, seatCodes: ['C-1', 'C-2'] },
      undefined,
      { skipRateLimit: true },
    );
    const refA = holdA.body.paymentRef as string;
    const bookingAId = holdA.body.bookingId as string;
    const amountA = (holdA.body.pricing as { payableBdt: number }).payableBdt;

    // 9 minutes pass -> A's hold expired; B immediately grabs C-1, C-2
    clock.advanceMs(9 * 60 * 1000);
    const holdB = await holds.createHold(
      customerB,
      { eventId, seatCodes: ['C-1', 'C-2'] },
      undefined,
      { skipRateLimit: true },
    );
    const bookingBId = holdB.body.bookingId as string;

    const lateBody = JSON.stringify({
      event_id: `evt_late_${randomUUID().slice(0, 8)}`,
      type: 'payment.succeeded',
      payment_ref: refA,
      amount: amountA,
    });
    const lateSig = sign(lateBody);
    const lateRes = await payments.handlePaymentWebhook(lateBody, lateSig.ts, lateSig.sig);
    expect(lateRes.outcome).toBe('LATE_PAYMENT_REFUND_REQUIRED');

    const bookingA = await prisma.booking.findUnique({ where: { id: bookingAId } });
    const bookingB = await prisma.booking.findUnique({ where: { id: bookingBId } });
    expect(bookingA?.status).toBe(BookingStatus.LATE_PAYMENT_REFUND_REQUIRED);
    expect(bookingB?.status).toBe(BookingStatus.HELD);

    const activeBSeats = await prisma.bookingSeat.count({
      where: { bookingId: bookingBId, status: BookingSeatStatus.HELD },
    });
    expect(activeBSeats).toBe(2);
  });

  it('TC-19: tampered body (1 changed char) and 6-min-old timestamp are rejected AND still audited', async () => {
    await resetEvent();

    const hold = await holds.createHold(
      customerA,
      { eventId, seatCodes: ['C-1', 'C-2'] },
      undefined,
      { skipRateLimit: true },
    );
    const paymentRef = hold.body.paymentRef as string;
    const bookingId = hold.body.bookingId as string;
    const amount = (hold.body.pricing as { payableBdt: number }).payableBdt;

    const originalBody = JSON.stringify({
      event_id: `evt_tamp_${randomUUID().slice(0, 8)}`,
      type: 'payment.succeeded',
      payment_ref: paymentRef,
      amount,
    });
    const { ts, sig } = sign(originalBody);
    const tamperedBody = originalBody.replace('evt_tamp_', 'evt_xamp_');

    await expect(payments.handlePaymentWebhook(tamperedBody, ts, sig)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    // 6 minutes old timestamp
    const staleTs = clock.nowUnixSeconds() - 360;
    const staleSig = sign(originalBody, staleTs);
    await expect(
      payments.handlePaymentWebhook(originalBody, staleSig.ts, staleSig.sig),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const booking = await prisma.booking.findUnique({ where: { id: bookingId } });
    expect(booking?.status).toBe(BookingStatus.HELD);

    const auditRows = await prisma.webhookEvent.findMany({ where: { paymentRef } });
    expect(
      auditRows.some((r) => r.verificationStatus === WebhookVerificationStatus.INVALID_SIGNATURE),
    ).toBe(true);
    expect(
      auditRows.some((r) => r.verificationStatus === WebhookVerificationStatus.STALE_TIMESTAMP),
    ).toBe(true);
  });

  it('TC-20: Customer B gets 404 on Customer A booking; RolesGuard returns 403 for CUSTOMER on ORGANIZER route', async () => {
    await resetEvent();

    const hold = await holds.createHold(
      customerA,
      { eventId, seatCodes: ['C-1', 'C-2'] },
      undefined,
      { skipRateLimit: true },
    );
    const bookingId = hold.body.bookingId as string;

    await expect(bookings.getBookingById(customerB, bookingId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(bookings.cancelSeats(customerB, bookingId, {})).rejects.toBeInstanceOf(
      NotFoundException,
    );

    // Verify RolesGuard blocks CUSTOMER on an @Roles(ORGANIZER) handler (403 Forbidden)
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue([UserRole.ORGANIZER]),
    } as unknown as Reflector;
    const guard = new RolesGuard(reflector);
    const mockCtx = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({ getRequest: () => ({ user: customerA }) }),
    } as unknown as ExecutionContext;

    expect(() => guard.canActivate(mockCtx)).toThrow(ForbiddenException);
  });

  it('amount mismatch marks booking AMOUNT_MISMATCH and exposes reason', async () => {
    await resetEvent();

    const hold = await holds.createHold(
      customerA,
      { eventId, seatCodes: ['C-1', 'C-2'] },
      undefined,
      { skipRateLimit: true },
    );
    const paymentRef = hold.body.paymentRef as string;
    const bookingId = hold.body.bookingId as string;
    const wrongAmount = (hold.body.pricing as { payableBdt: number }).payableBdt - 10;

    const body = JSON.stringify({
      event_id: `evt_mis_${randomUUID().slice(0, 8)}`,
      type: 'payment.succeeded',
      payment_ref: paymentRef,
      amount: wrongAmount,
    });
    const { ts, sig } = sign(body);
    const res = await payments.handlePaymentWebhook(body, ts, sig);
    expect(res.outcome).toBe('AMOUNT_MISMATCH');

    const booking = await prisma.booking.findUnique({ where: { id: bookingId } });
    expect(booking?.status).toBe(BookingStatus.AMOUNT_MISMATCH);
    expect(booking?.failureReason).toContain('Amount mismatch');
  });
});
