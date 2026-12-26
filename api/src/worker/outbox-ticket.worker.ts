import { Logger } from '@nestjs/common';
import { BookingSeatStatus, OutboxStatus, PrismaClient, TicketStatus } from '@prisma/client';
import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { ClockService } from '../common/clock/clock.service';
import { OUTBOX_TICKET_QUEUE, OutboxTicketJobData } from './queues';

const logger = new Logger('OutboxTicketWorker');
const MAX_OUTBOX_ATTEMPTS = 5;

/**
 * Idempotent ticket generator (safe to run multiple times for the same booking — TC-16).
 * Relies on UNIQUE(booking_seat_id) and UNIQUE(ticket_code) with skipDuplicates: true.
 */
export async function processOutboxTicketEvent(
  prisma: PrismaClient,
  outboxEventId: string,
  bookingId: string,
  now: Date,
): Promise<{ createdCount: number; skipped: boolean }> {
  return prisma.$transaction(
    async (tx) => {
      const booking = await tx.booking.findUnique({
        where: { id: bookingId },
        include: {
          seats: {
            where: {
              status: { in: [BookingSeatStatus.PAID, BookingSeatStatus.CANCELLED] },
            },
            select: { id: true, seatId: true, seatCode: true, status: true },
          },
        },
      });

      if (!booking || !booking.paidAt) {
        await tx.outboxEvent.updateMany({
          where: { id: outboxEventId, status: OutboxStatus.PENDING },
          data: {
            status: OutboxStatus.FAILED,
            lastError: 'Booking not found or not paid.',
            processedAt: now,
          },
        });
        return { createdCount: 0, skipped: true };
      }

      const ticketRows = booking.seats.map((seat) => ({
        bookingId: booking.id,
        bookingSeatId: seat.id,
        eventId: booking.eventId,
        seatId: seat.seatId,
        ticketCode: `TKT-${booking.paymentRef}-${seat.seatCode}`,
        status:
          seat.status === BookingSeatStatus.CANCELLED ? TicketStatus.VOID : TicketStatus.ACTIVE,
        issuedAt: booking.paidAt!,
        voidedAt: seat.status === BookingSeatStatus.CANCELLED ? now : null,
      }));

      let createdCount = 0;
      if (ticketRows.length > 0) {
        const result = await tx.ticket.createMany({
          data: ticketRows,
          skipDuplicates: true,
        });
        createdCount = result.count;
      }

      await tx.outboxEvent.updateMany({
        where: { id: outboxEventId },
        data: {
          status: OutboxStatus.PROCESSED,
          processedAt: now,
          lastError: null,
        },
      });

      return { createdCount, skipped: false };
    },
    { maxWait: 10_000, timeout: 15_000 },
  );
}

/**
 * Sweeps PENDING outbox_events due for processing and enqueues them into BullMQ
 * with deterministic jobId = outbox.id (crash recovery guarantee — Checkpoint C3).
 */
export async function sweepPendingOutbox(
  prisma: PrismaClient,
  queue: Queue<OutboxTicketJobData>,
  now: Date,
): Promise<number> {
  const pending = await prisma.outboxEvent.findMany({
    where: {
      eventType: 'BOOKING_PAID_ISSUE_TICKETS',
      status: OutboxStatus.PENDING,
      OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
    },
    orderBy: { createdAt: 'asc' },
    take: 50,
  });

  let enqueued = 0;
  for (const row of pending) {
    const payload = row.payload as { bookingId?: string; eventId?: string };
    if (!payload.bookingId || !payload.eventId) {
      await prisma.outboxEvent.update({
        where: { id: row.id },
        data: {
          status: OutboxStatus.FAILED,
          lastError: 'Invalid outbox payload (missing bookingId or eventId).',
          processedAt: now,
        },
      });
      continue;
    }

    await queue.add(
      'issue-tickets',
      {
        outboxEventId: row.id,
        bookingId: payload.bookingId,
        eventId: payload.eventId,
      },
      {
        jobId: `outbox-${row.id}`,
        removeOnComplete: 100,
        removeOnFail: 200,
      },
    );
    enqueued += 1;
  }

  return enqueued;
}

export function createOutboxTicketWorker(
  prisma: PrismaClient,
  clock: ClockService,
  connection: Redis,
): Worker<OutboxTicketJobData> {
  const worker = new Worker<OutboxTicketJobData>(
    OUTBOX_TICKET_QUEUE,
    async (job) => {
      const now = clock.now();
      try {
        const res = await processOutboxTicketEvent(
          prisma,
          job.data.outboxEventId,
          job.data.bookingId,
          now,
        );
        logger.log(
          `Processed outbox=${job.data.outboxEventId} booking=${job.data.bookingId} createdTickets=${res.createdCount}`,
        );
        return res;
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        const existing = await prisma.outboxEvent.findUnique({
          where: { id: job.data.outboxEventId },
          select: { attempts: true },
        });
        const nextAttempts = (existing?.attempts ?? 0) + 1;
        const exhausted = nextAttempts >= MAX_OUTBOX_ATTEMPTS;
        const backoffMs = Math.min(2 ** nextAttempts * 5_000, 300_000);

        await prisma.outboxEvent.updateMany({
          where: { id: job.data.outboxEventId, status: OutboxStatus.PENDING },
          data: {
            attempts: nextAttempts,
            status: exhausted ? OutboxStatus.FAILED : OutboxStatus.PENDING,
            lastError: errorMsg.slice(0, 500),
            nextRetryAt: exhausted ? null : new Date(now.getTime() + backoffMs),
          },
        });
        throw err;
      }
    },
    { connection, concurrency: 5 },
  );

  worker.on('failed', (job, err) => {
    logger.warn(`Outbox job ${job?.id ?? 'unknown'} failed: ${err.message}`);
  });

  return worker;
}
