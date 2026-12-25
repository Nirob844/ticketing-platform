import Redis from 'ioredis';

export const OUTBOX_TICKET_QUEUE = 'outbox-ticket';
export const GATEWAY_RETRY_QUEUE = 'gateway-retry';
export const SEAT_EVENTS_REDIS_CHANNEL = 'seat-events:broadcast';

export interface OutboxTicketJobData {
  outboxEventId: string;
  bookingId: string;
  eventId: string;
}

export interface GatewayRetryJobData {
  eventId: string;
  type: 'payment.succeeded' | 'payment.failed';
  paymentRef: string;
  amount: number;
}

/**
 * Creates a BullMQ-compatible IORedis connection.
 * BullMQ requires maxRetriesPerRequest: null for blocking worker commands.
 */
export function createBullRedisConnection(): Redis {
  const url = process.env.REDIS_URL || 'redis://localhost:6379';
  return new Redis(url, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });
}
