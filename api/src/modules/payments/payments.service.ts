import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  BookingSeatStatus,
  BookingStatus,
  OutboxStatus,
  Prisma,
  WebhookVerificationStatus,
} from '@prisma/client';
import { ClockService } from '../../common/clock/clock.service';
import { SeatEventBusService } from '../../common/events-bus/seat-event-bus.service';
import { SeatChangeItem, SeatStateEventPayload } from '../../common/events-bus/seat-event.types';
import { PrismaService } from '../../common/prisma/prisma.service';
import { expireStaleHoldsInLockedRows } from '../holds/utils/hold-expiry.util';
import { RowSeatState, validateHoldRules } from '../holds/validators/lonely-seat.validator';
import { isWebhookTimestampFresh, verifyWebhookSignature } from './utils/webhook-signature.util';

interface ParsedWebhookPayload {
  event_id: string;
  type: 'payment.succeeded' | 'payment.failed';
  payment_ref: string;
  amount: number;
}

const CONFIRMED_STATES: BookingStatus[] = [
  BookingStatus.PAID,
  BookingStatus.PARTIALLY_REFUNDED,
  BookingStatus.CANCELLED,
];

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly seatEventBus: SeatEventBusService,
  ) {}

  private getWebhookSecret(): string {
    const secret = process.env.PAYMENT_WEBHOOK_SECRET?.trim();
    if (!secret) {
      throw new InternalServerErrorException('PAYMENT_WEBHOOK_SECRET is not configured.');
    }
    return secret;
  }

  private tryExtractFields(rawBody: string): {
    providerEventId: string | null;
    eventType: string | null;
    paymentRef: string | null;
    amountBdt: number | null;
    parsed: Record<string, unknown> | null;
  } {
    try {
      const obj = JSON.parse(rawBody) as unknown;
      if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
        return {
          providerEventId: null,
          eventType: null,
          paymentRef: null,
          amountBdt: null,
          parsed: null,
        };
      }
      const rec = obj as Record<string, unknown>;
      return {
        providerEventId: typeof rec.event_id === 'string' ? rec.event_id : null,
        eventType: typeof rec.type === 'string' ? rec.type : null,
        paymentRef: typeof rec.payment_ref === 'string' ? rec.payment_ref : null,
        amountBdt:
          typeof rec.amount === 'number' && Number.isInteger(rec.amount) ? rec.amount : null,
        parsed: rec,
      };
    } catch {
      return {
        providerEventId: null,
        eventType: null,
        paymentRef: null,
        amountBdt: null,
        parsed: null,
      };
    }
  }

  private validatePayload(
    parsed: Record<string, unknown> | null,
  ): ParsedWebhookPayload | null {
    if (!parsed) return null;
    const { event_id, type, payment_ref, amount } = parsed;
    if (typeof event_id !== 'string' || !event_id.trim()) return null;
    if (type !== 'payment.succeeded' && type !== 'payment.failed') return null;
    if (typeof payment_ref !== 'string' || !payment_ref.trim()) return null;
    if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
    return {
      event_id: event_id.trim(),
      type,
      payment_ref: payment_ref.trim(),
      amount,
    };
  }

  async handlePaymentWebhook(
    rawBody: string,
    timestampHeader: string | undefined,
    signatureHeader: string | undefined,
  ): Promise<{ ok: true; outcome: string; webhookEventId: string; duplicate?: boolean }> {
    const secret = this.getWebhookSecret();
    const now = this.clock.now();
    const nowUnix = Math.floor(now.getTime() / 1000);
    const extracted = this.tryExtractFields(rawBody);

    // 1. Verify timestamp freshness (±5 minutes replay protection, TC-19)
    if (!isWebhookTimestampFresh(timestampHeader, nowUnix)) {
      await this.prisma.webhookEvent.create({
        data: {
          providerEventId: extracted.providerEventId,
          eventType: extracted.eventType,
          paymentRef: extracted.paymentRef,
          amountBdt: extracted.amountBdt,
          timestampHeader: timestampHeader ?? null,
          signatureHeader: signatureHeader ?? null,
          rawBody,
          verificationStatus: WebhookVerificationStatus.STALE_TIMESTAMP,
          processingOutcome: 'REJECTED_STALE_TIMESTAMP',
          rejectionReason: 'X-Timestamp is missing, invalid, or older/newer than 5 minutes.',
          receivedAt: now,
        },
      });
      throw new UnauthorizedException({
        code: 'STALE_TIMESTAMP',
        message: 'Webhook timestamp is missing, invalid, or outside the 5-minute window.',
      });
    }

    // 2. Verify HMAC-SHA256 signature against exact rawBody bytes (TC-19)
    if (!verifyWebhookSignature(secret, timestampHeader!.trim(), rawBody, signatureHeader)) {
      await this.prisma.webhookEvent.create({
        data: {
          providerEventId: extracted.providerEventId,
          eventType: extracted.eventType,
          paymentRef: extracted.paymentRef,
          amountBdt: extracted.amountBdt,
          timestampHeader: timestampHeader ?? null,
          signatureHeader: signatureHeader ?? null,
          rawBody,
          verificationStatus: WebhookVerificationStatus.INVALID_SIGNATURE,
          processingOutcome: 'REJECTED_INVALID_SIGNATURE',
          rejectionReason: 'HMAC-SHA256 signature mismatch.',
          receivedAt: now,
        },
      });
      throw new UnauthorizedException({
        code: 'INVALID_SIGNATURE',
        message: 'Invalid webhook signature.',
      });
    }

    // 3. Validate JSON structure & required fields
    const payload = this.validatePayload(extracted.parsed);
    if (!payload) {
      await this.prisma.webhookEvent.create({
        data: {
          providerEventId: extracted.providerEventId,
          eventType: extracted.eventType,
          paymentRef: extracted.paymentRef,
          amountBdt: extracted.amountBdt,
          timestampHeader: timestampHeader ?? null,
          signatureHeader: signatureHeader ?? null,
          rawBody,
          verificationStatus: WebhookVerificationStatus.MALFORMED,
          processingOutcome: 'REJECTED_MALFORMED',
          rejectionReason: 'Webhook body is invalid JSON or missing required fields.',
          receivedAt: now,
        },
      });
      throw new BadRequestException({
        code: 'MALFORMED_WEBHOOK',
        message: 'Webhook body is invalid JSON or missing required fields.',
      });
    }

    const emittedEvents: SeatStateEventPayload[] = [];

    const txResult = await this.prisma.$transaction(
      async (tx) => {
        // 4. ALWAYS append every received webhook to permanent audit log (no UNIQUE on provider_event_id)
        const auditRow = await tx.webhookEvent.create({
          data: {
            providerEventId: payload.event_id,
            eventType: payload.type,
            paymentRef: payload.payment_ref,
            amountBdt: Number.isInteger(payload.amount) ? payload.amount : null,
            timestampHeader: timestampHeader!.trim(),
            signatureHeader: signatureHeader!.trim(),
            rawBody,
            verificationStatus: WebhookVerificationStatus.VALID,
            processingOutcome: 'PENDING',
            receivedAt: now,
          },
        });

        // 5. Atomic deduplication gate via processed_webhook_events (TC-16)
        const inserted = await tx.$queryRaw<Array<{ provider_event_id: string }>>`
          INSERT INTO processed_webhook_events (provider_event_id, first_webhook_event_id, processed_at)
          VALUES (${payload.event_id}, ${auditRow.id}::uuid, ${now})
          ON CONFLICT (provider_event_id) DO NOTHING
          RETURNING provider_event_id
        `;

        if (inserted.length === 0) {
          await tx.webhookEvent.update({
            where: { id: auditRow.id },
            data: {
              isDuplicate: true,
              processingOutcome: 'DUPLICATE_IGNORED',
            },
          });
          return {
            ok: true as const,
            outcome: 'DUPLICATE_IGNORED',
            webhookEventId: auditRow.id,
            duplicate: true,
          };
        }

        // 6. Look up booking metadata first (no lock yet so we respect lock hierarchy: event_rows -> booking)
        const bookingMeta = await tx.booking.findUnique({
          where: { paymentRef: payload.payment_ref },
          include: {
            event: { select: { id: true, maxSeatsPerBooking: true } },
            seats: {
              include: {
                row: { select: { id: true, rowLabel: true, seatCount: true } },
                seat: { select: { seatNumber: true } },
              },
            },
          },
        });

        if (!bookingMeta) {
          await tx.webhookEvent.update({
            where: { id: auditRow.id },
            data: {
              processingOutcome: 'BOOKING_NOT_FOUND',
              rejectionReason: `No booking found for payment_ref=${payload.payment_ref}`,
            },
          });
          return {
            ok: true as const,
            outcome: 'BOOKING_NOT_FOUND',
            webhookEventId: auditRow.id,
          };
        }

        // 7. Lock sorted event_rows FIRST (exact same order as POST /holds — zero deadlocks!)
        const rowIds = [...new Set(bookingMeta.seats.map((s) => s.rowId))].sort();
        if (rowIds.length > 0) {
          await tx.$queryRaw`
            SELECT id
            FROM event_rows
            WHERE event_id = ${bookingMeta.eventId}::uuid
              AND id = ANY(${rowIds}::uuid[])
            ORDER BY id
            FOR UPDATE
          `;
        }

        // 8. Lock booking row & re-read authoritative fresh status (D4)
        const [freshBooking] = await tx.$queryRaw<
          Array<{
            id: string;
            status: BookingStatus;
            hold_expires_at: Date;
            payable_poisha: number;
            payable_bdt: number;
          }>
        >`
          SELECT id, status, hold_expires_at, payable_poisha, payable_bdt
          FROM bookings
          WHERE id = ${bookingMeta.id}::uuid
          FOR UPDATE
        `;

        let outcome = 'IGNORED';
        let rejectionReason: string | null = null;

        if (payload.type === 'payment.failed') {
          if (
            CONFIRMED_STATES.includes(freshBooking.status) ||
            freshBooking.status === BookingStatus.LATE_PAYMENT_REFUND_REQUIRED
          ) {
            // Out-of-order safety (TC-17): payment.failed after payment.succeeded leaves booking PAID
            outcome = 'IGNORED_ALREADY_CONFIRMED';
          } else if (freshBooking.status === BookingStatus.HELD) {
            await tx.$executeRaw`
              UPDATE bookings
              SET status = 'PAYMENT_FAILED',
                  failure_reason = 'Payment failed at gateway',
                  updated_at = ${now}
              WHERE id = ${freshBooking.id}::uuid AND status = 'HELD'
            `;

            const released = await tx.$queryRaw<
              Array<{ seat_id: string; seat_code: string; row_id: string; section_id: string }>
            >`
              UPDATE booking_seats
              SET status = 'EXPIRED', released_at = ${now}
              WHERE booking_id = ${freshBooking.id}::uuid AND status = 'HELD'
              RETURNING seat_id, seat_code, row_id, section_id
            `;

            if (released.length > 0) {
              const [{ current_seq: nextSeq }] = await tx.$queryRaw<
                Array<{ current_seq: number }>
              >`
                UPDATE events
                SET current_seq = current_seq + 1, updated_at = ${now}
                WHERE id = ${bookingMeta.eventId}::uuid
                RETURNING current_seq
              `;
              const changes: SeatChangeItem[] = released.map((s) => ({
                seatId: s.seat_id,
                seatCode: s.seat_code,
                rowId: s.row_id,
                sectionId: s.section_id,
                status: 'AVAILABLE',
              }));
              await tx.seatStateEvent.create({
                data: {
                  eventId: bookingMeta.eventId,
                  seq: nextSeq,
                  reason: 'EXPIRE',
                  changes: changes as unknown as Prisma.InputJsonValue,
                  createdAt: now,
                },
              });
              emittedEvents.push({
                eventId: bookingMeta.eventId,
                seq: nextSeq,
                reason: 'EXPIRE',
                changes,
                createdAt: now.toISOString(),
              });
            }

            outcome = 'MARKED_PAYMENT_FAILED';
          } else {
            outcome = `IGNORED_STATE_${freshBooking.status}`;
          }
        } else {
          // payment.succeeded
          if (CONFIRMED_STATES.includes(freshBooking.status)) {
            outcome = 'IGNORED_ALREADY_CONFIRMED';
          } else if (
            !Number.isInteger(payload.amount) ||
            payload.amount * 100 !== freshBooking.payable_poisha
          ) {
            // Strict amount check: BDT integer * 100 === payable_poisha
            rejectionReason = `Amount mismatch: received ${payload.amount} BDT, expected ${freshBooking.payable_bdt} BDT.`;
            await tx.booking.update({
              where: { id: freshBooking.id },
              data: {
                status: BookingStatus.AMOUNT_MISMATCH,
                failureReason: rejectionReason,
                updatedAt: now,
              },
            });

            const released = await tx.$queryRaw<
              Array<{ seat_id: string; seat_code: string; row_id: string; section_id: string }>
            >`
              UPDATE booking_seats
              SET status = 'EXPIRED', released_at = ${now}
              WHERE booking_id = ${freshBooking.id}::uuid AND status = 'HELD'
              RETURNING seat_id, seat_code, row_id, section_id
            `;

            if (released.length > 0) {
              const [{ current_seq: nextSeq }] = await tx.$queryRaw<
                Array<{ current_seq: number }>
              >`
                UPDATE events
                SET current_seq = current_seq + 1, updated_at = ${now}
                WHERE id = ${bookingMeta.eventId}::uuid
                RETURNING current_seq
              `;
              const changes: SeatChangeItem[] = released.map((s) => ({
                seatId: s.seat_id,
                seatCode: s.seat_code,
                rowId: s.row_id,
                sectionId: s.section_id,
                status: 'AVAILABLE',
              }));
              await tx.seatStateEvent.create({
                data: {
                  eventId: bookingMeta.eventId,
                  seq: nextSeq,
                  reason: 'EXPIRE',
                  changes: changes as unknown as Prisma.InputJsonValue,
                  createdAt: now,
                },
              });
              emittedEvents.push({
                eventId: bookingMeta.eventId,
                seq: nextSeq,
                reason: 'EXPIRE',
                changes,
                createdAt: now.toISOString(),
              });
            }

            outcome = 'AMOUNT_MISMATCH';
          } else {
            const isOnTime =
              freshBooking.status === BookingStatus.HELD &&
              freshBooking.hold_expires_at.getTime() > now.getTime();

            if (isOnTime) {
              // Normal on-time confirmation
              await tx.$executeRaw`
                UPDATE bookings
                SET status = 'PAID', paid_at = ${now}, failure_reason = NULL, updated_at = ${now}
                WHERE id = ${freshBooking.id}::uuid AND status = 'HELD'
              `;

              await tx.$executeRaw`
                UPDATE booking_seats
                SET status = 'PAID'
                WHERE booking_id = ${freshBooking.id}::uuid AND status = 'HELD'
              `;

              const [{ current_seq: nextSeq }] = await tx.$queryRaw<
                Array<{ current_seq: number }>
              >`
                UPDATE events
                SET current_seq = current_seq + 1, updated_at = ${now}
                WHERE id = ${bookingMeta.eventId}::uuid
                RETURNING current_seq
              `;

              const changes: SeatChangeItem[] = bookingMeta.seats.map((s) => ({
                seatId: s.seatId,
                seatCode: s.seatCode,
                rowId: s.rowId,
                sectionId: s.sectionId,
                status: 'PAID',
                bookingId: freshBooking.id,
              }));

              await tx.seatStateEvent.create({
                data: {
                  eventId: bookingMeta.eventId,
                  seq: nextSeq,
                  reason: 'PAID',
                  changes: changes as unknown as Prisma.InputJsonValue,
                  createdAt: now,
                },
              });

              await tx.outboxEvent.create({
                data: {
                  eventType: 'BOOKING_PAID_ISSUE_TICKETS',
                  aggregateId: freshBooking.id,
                  payload: { bookingId: freshBooking.id, eventId: bookingMeta.eventId },
                  status: OutboxStatus.PENDING,
                  createdAt: now,
                },
              });

              emittedEvents.push({
                eventId: bookingMeta.eventId,
                seq: nextSeq,
                reason: 'PAID',
                changes,
                createdAt: now.toISOString(),
              });

              outcome = 'BOOKING_PAID';
            } else {
              // Late payment reclaim (D3, TC-18) inside the SAME sorted event_rows FOR UPDATE lock
              const expireEvent = await expireStaleHoldsInLockedRows(
                tx,
                bookingMeta.eventId,
                rowIds,
                now,
              );
              if (expireEvent) {
                emittedEvents.push(expireEvent);
              }

              const activeSeats = await tx.bookingSeat.findMany({
                where: {
                  eventId: bookingMeta.eventId,
                  rowId: { in: rowIds },
                  status: { in: [BookingSeatStatus.HELD, BookingSeatStatus.PAID] },
                },
                select: { seatId: true, rowId: true },
              });

              const activeSeatIds = new Set(activeSeats.map((s) => s.seatId));
              const conflicts = bookingMeta.seats
                .filter((s) => activeSeatIds.has(s.seatId))
                .map((s) => s.seatCode)
                .sort();

              if (conflicts.length > 0) {
                rejectionReason = `Late payment arrived after hold expired; seat(s) already taken: ${conflicts.join(', ')}.`;
                await tx.booking.update({
                  where: { id: freshBooking.id },
                  data: {
                    status: BookingStatus.LATE_PAYMENT_REFUND_REQUIRED,
                    failureReason: rejectionReason,
                    updatedAt: now,
                  },
                });
                outcome = 'LATE_PAYMENT_REFUND_REQUIRED';
              } else {
                // Verify lonely-seat invariant before reclaiming (D3 edge case)
                const seatsInLockedRows = await tx.seat.findMany({
                  where: { eventId: bookingMeta.eventId, rowId: { in: rowIds } },
                  select: { id: true, rowId: true, seatNumber: true },
                });
                const activeByRow = new Map<string, Set<number>>();
                for (const s of seatsInLockedRows) {
                  if (activeSeatIds.has(s.id)) {
                    const set = activeByRow.get(s.rowId) ?? new Set<number>();
                    set.add(s.seatNumber);
                    activeByRow.set(s.rowId, set);
                  }
                }

                const rowMetaById = new Map<
                  string,
                  { rowLabel: string; seatCount: number; selected: number[] }
                >();
                for (const s of bookingMeta.seats) {
                  const meta = rowMetaById.get(s.rowId) ?? {
                    rowLabel: s.row.rowLabel,
                    seatCount: s.row.seatCount,
                    selected: [],
                  };
                  meta.selected.push(s.seat.seatNumber);
                  rowMetaById.set(s.rowId, meta);
                }

                const rowStates: RowSeatState[] = [...rowMetaById.entries()].map(
                  ([rowId, meta]) => ({
                    rowLabel: meta.rowLabel,
                    seatCount: meta.seatCount,
                    takenSeatNumbers: [...(activeByRow.get(rowId) ?? [])],
                    selectedSeatNumbers: meta.selected,
                  }),
                );

                const allSeatCodes = bookingMeta.seats.map((s) => s.seatCode);
                const violations = validateHoldRules(
                  bookingMeta.event.maxSeatsPerBooking,
                  allSeatCodes,
                  rowStates,
                );

                if (violations.length > 0) {
                  rejectionReason = `Late payment arrived after hold expired; reclaiming would violate seat rule(s): ${violations
                    .map((v) => v.message)
                    .join(' ')}`;
                  await tx.booking.update({
                    where: { id: freshBooking.id },
                    data: {
                      status: BookingStatus.LATE_PAYMENT_REFUND_REQUIRED,
                      failureReason: rejectionReason,
                      updatedAt: now,
                    },
                  });
                  outcome = 'LATE_PAYMENT_REFUND_REQUIRED';
                } else {
                  // Safe to re-claim and confirm!
                  await tx.booking.update({
                    where: { id: freshBooking.id },
                    data: {
                      status: BookingStatus.PAID,
                      paidAt: now,
                      failureReason: null,
                      updatedAt: now,
                    },
                  });

                  await tx.$executeRaw`
                    UPDATE booking_seats
                    SET status = 'PAID', released_at = NULL
                    WHERE booking_id = ${freshBooking.id}::uuid
                  `;

                  const [{ current_seq: nextSeq }] = await tx.$queryRaw<
                    Array<{ current_seq: number }>
                  >`
                    UPDATE events
                    SET current_seq = current_seq + 1, updated_at = ${now}
                    WHERE id = ${bookingMeta.eventId}::uuid
                    RETURNING current_seq
                  `;

                  const changes: SeatChangeItem[] = bookingMeta.seats.map((s) => ({
                    seatId: s.seatId,
                    seatCode: s.seatCode,
                    rowId: s.rowId,
                    sectionId: s.sectionId,
                    status: 'PAID',
                    bookingId: freshBooking.id,
                  }));

                  await tx.seatStateEvent.create({
                    data: {
                      eventId: bookingMeta.eventId,
                      seq: nextSeq,
                      reason: 'LATE_RECLAIM',
                      changes: changes as unknown as Prisma.InputJsonValue,
                      createdAt: now,
                    },
                  });

                  await tx.outboxEvent.create({
                    data: {
                      eventType: 'BOOKING_PAID_ISSUE_TICKETS',
                      aggregateId: freshBooking.id,
                      payload: { bookingId: freshBooking.id, eventId: bookingMeta.eventId },
                      status: OutboxStatus.PENDING,
                      createdAt: now,
                    },
                  });

                  emittedEvents.push({
                    eventId: bookingMeta.eventId,
                    seq: nextSeq,
                    reason: 'LATE_RECLAIM',
                    changes,
                    createdAt: now.toISOString(),
                  });

                  outcome = 'LATE_PAYMENT_RECLAIMED';
                }
              }
            }
          }
        }

        await tx.webhookEvent.update({
          where: { id: auditRow.id },
          data: {
            processingOutcome: outcome,
            rejectionReason,
          },
        });

        return {
          ok: true as const,
          outcome,
          webhookEventId: auditRow.id,
        };
      },
      { maxWait: 10_000, timeout: 15_000 },
    );

    // 9. Emit post-commit seat events ONLY after DB transaction commits cleanly
    for (const ev of emittedEvents) {
      this.seatEventBus.emit(ev);
    }

    return txResult;
  }
}
