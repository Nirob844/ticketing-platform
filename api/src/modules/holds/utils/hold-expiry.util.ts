import { Prisma } from '@prisma/client';
import { SeatChangeItem, SeatStateEventPayload } from '../../../common/events-bus/seat-event.types';

/**
 * Shared helper to expire stale HELD seats inside already-locked event_rows.
 * Reused by POST /holds (Part A, TC-14) and D3 late-payment reclaim (Part C).
 */
export async function expireStaleHoldsInLockedRows(
  tx: Prisma.TransactionClient,
  eventId: string,
  rowIds: string[],
  now: Date,
): Promise<SeatStateEventPayload | null> {
  if (rowIds.length === 0) {
    return null;
  }

  const expiredSeats = await tx.$queryRaw<
    Array<{
      booking_id: string;
      seat_id: string;
      seat_code: string;
      row_id: string;
      section_id: string;
    }>
  >`
    UPDATE booking_seats bs
    SET status = 'EXPIRED', released_at = ${now}
    FROM bookings b
    WHERE bs.booking_id = b.id
      AND bs.event_id = ${eventId}::uuid
      AND bs.row_id = ANY(${rowIds}::uuid[])
      AND bs.status = 'HELD'
      AND b.hold_expires_at <= ${now}
    RETURNING bs.booking_id, bs.seat_id, bs.seat_code, bs.row_id, bs.section_id
  `;

  if (expiredSeats.length === 0) {
    return null;
  }

  const affectedBookingIds = [...new Set(expiredSeats.map((s) => s.booking_id))];
  await tx.$executeRaw`
    UPDATE bookings b
    SET status = 'EXPIRED', updated_at = ${now}
    WHERE b.id = ANY(${affectedBookingIds}::uuid[])
      AND b.status = 'HELD'
      AND b.hold_expires_at <= ${now}
      AND NOT EXISTS (
        SELECT 1 FROM booking_seats bs
        WHERE bs.booking_id = b.id AND bs.status = 'HELD'
      )
  `;

  const [{ current_seq: nextSeq }] = await tx.$queryRaw<Array<{ current_seq: number }>>`
    UPDATE events
    SET current_seq = current_seq + 1, updated_at = ${now}
    WHERE id = ${eventId}::uuid
    RETURNING current_seq
  `;

  const changes: SeatChangeItem[] = expiredSeats.map((s) => ({
    seatId: s.seat_id,
    seatCode: s.seat_code,
    rowId: s.row_id,
    sectionId: s.section_id,
    status: 'AVAILABLE',
  }));

  await tx.seatStateEvent.create({
    data: {
      eventId,
      seq: nextSeq,
      reason: 'EXPIRE',
      changes: changes as unknown as Prisma.InputJsonValue,
      createdAt: now,
    },
  });

  return {
    eventId,
    seq: nextSeq,
    reason: 'EXPIRE',
    changes,
    createdAt: now.toISOString(),
  };
}
