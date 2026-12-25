import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { Queue } from 'bullmq';
import { ClockService } from '../common/clock/clock.service';
import { createGatewayRetryWorker } from './gateway-retry.worker';
import { sweepExpiredHolds } from './hold-expiry.worker';
import { createOutboxTicketWorker, sweepPendingOutbox } from './outbox-ticket.worker';
import {
  OUTBOX_TICKET_QUEUE,
  OutboxTicketJobData,
  createBullRedisConnection,
} from './queues';

const logger = new Logger('WorkerMain');

const OUTBOX_SWEEP_INTERVAL_MS = 3_000;
const HOLD_EXPIRY_SWEEP_INTERVAL_MS = 10_000;

async function bootstrapWorker(): Promise<void> {
  const prisma = new PrismaClient();
  await prisma.$connect();

  const clock = new ClockService();
  const outboxQueueConn = createBullRedisConnection();
  const outboxWorkerConn = createBullRedisConnection();
  const gatewayWorkerConn = createBullRedisConnection();
  const pubConn = createBullRedisConnection();

  const outboxQueue = new Queue<OutboxTicketJobData>(OUTBOX_TICKET_QUEUE, {
    connection: outboxQueueConn,
  });

  const outboxWorker = createOutboxTicketWorker(prisma, clock, outboxWorkerConn);
  const gatewayWorker = createGatewayRetryWorker(clock, gatewayWorkerConn);

  let outboxSweepRunning = false;
  const outboxTimer = setInterval(() => {
    if (outboxSweepRunning) return;
    outboxSweepRunning = true;
    sweepPendingOutbox(prisma, outboxQueue, clock.now())
      .catch((err) => logger.warn(`Outbox sweep error: ${String(err)}`))
      .finally(() => {
        outboxSweepRunning = false;
      });
  }, OUTBOX_SWEEP_INTERVAL_MS);

  let expirySweepRunning = false;
  const expiryTimer = setInterval(() => {
    if (expirySweepRunning) return;
    expirySweepRunning = true;
    sweepExpiredHolds(prisma, pubConn, clock.now())
      .catch((err) => logger.warn(`Hold expiry sweep error: ${String(err)}`))
      .finally(() => {
        expirySweepRunning = false;
      });
  }, HOLD_EXPIRY_SWEEP_INTERVAL_MS);

  // Run one initial outbox sweep immediately on boot for crash recovery (C3)
  sweepPendingOutbox(prisma, outboxQueue, clock.now()).catch((err) =>
    logger.warn(`Initial outbox sweep error: ${String(err)}`),
  );

  logger.log('BullMQ workers started: outbox-ticket, gateway-retry, hold-expiry sweeper.');

  const shutdown = async (signal: string) => {
    logger.log(`Received ${signal}; shutting down workers cleanly...`);
    clearInterval(outboxTimer);
    clearInterval(expiryTimer);
    await Promise.allSettled([
      outboxWorker.close(),
      gatewayWorker.close(),
      outboxQueue.close(),
    ]);
    await Promise.allSettled([
      outboxQueueConn.quit(),
      outboxWorkerConn.quit(),
      gatewayWorkerConn.quit(),
      pubConn.quit(),
      prisma.$disconnect(),
    ]);
    process.exit(0);
  };

  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}

bootstrapWorker().catch((err) => {
  logger.error('Worker bootstrap failed', err instanceof Error ? err.stack : String(err));
  process.exit(1);
});
