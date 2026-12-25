import { Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { SeatStateEventPayload } from '../common/events-bus/seat-event.types';
import { expireStaleHoldsInLockedRows } from '../modules/holds/utils/hold-expiry.util';
import { SEAT_EVENTS_REDIS_CHANNEL } from './queues';

const logger = new Logger('HoldExpiryWorker');

/**
 * Periodically expires stale HELD seats across all events using the exact same
 * sorted event_rows FOR UPDATE lock order as POST /holds and payment webhooks.
 * Publishes committed EXPIRE deltas to Redis pub/sub for Socket.IO broadcast.
 */
export async function sweepExpiredHolds(
  prisma: PrismaClient,
  publisher: Redis | null,
  now: Date,
): Promise<SeatStateEventPayload[]> {
  const staleRows = await prisma.$queryRaw<Array<{ event_id: string; row_id: string }>>`
    SELECT DISTINCT bs.event_id, bs.row_id
    FROM booking_seats bs
    INNER JOIN bookings b ON b.id = bs.booking_id
    WHERE bs.status = 'HELD'
      AND b.hold_expires_at <= ${now}
    LIMIT 200
  `;

  if (staleRows.length === 0) {
    return [];
  }

  const rowsByEvent = new Map<string, string[]>();
  for (const r of staleRows) {
    const list = rowsByEvent.get(r.event_id) ?? [];
    list.push(r.row_id);
    rowsByEvent.set(r.event_id, list);
  }

  const emitted: SeatStateEventPayload[] = [];

  for (const [eventId, rawRowIds] of rowsByEvent.entries()) {
    const rowIds = [...new Set(rawRowIds)].sort();
    const eventPayload = await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`
          SELECT id
          FROM event_rows
          WHERE event_id = ${eventId}::uuid
            AND id = ANY(${rowIds}::uuid[])
          ORDER BY id
          FOR UPDATE
        `;
        return expireStaleHoldsInLockedRows(tx, eventId, rowIds, now);
      },
      { maxWait: 10_000, timeout: 15_000 },
    );

    if (eventPayload) {
      emitted.push(eventPayload);
      if (publisher) {
        try {
          await publisher.publish(SEAT_EVENTS_REDIS_CHANNEL, JSON.stringify(eventPayload));
        } catch (err) {
          logger.warn(`Failed to publish EXPIRE event seq=${eventPayload.seq}: ${String(err)}`);
        }
      }
      logger.log(
        `Expired ${eventPayload.changes.length} seat(s) for event=${eventId} seq=${eventPayload.seq}`,
      );
    }
  }

  return emitted;
}
