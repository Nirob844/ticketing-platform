import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { BookingSeatStatus, BookingStatus, Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import { ClockService } from '../../common/clock/clock.service';
import { SeatEventBusService } from '../../common/events-bus/seat-event-bus.service';
import { SeatChangeItem, SeatStateEventPayload } from '../../common/events-bus/seat-event.types';
import { PrismaService } from '../../common/prisma/prisma.service';
import { SessionData } from '../auth';
import {
  PricingConfigInput,
  PricingSeatInput,
  PromotionInput,
  RefundTier,
  priceBooking,
} from '../pricing';
import { CreateHoldDto } from './dto/create-hold.dto';
import { expireStaleHoldsInLockedRows } from './services/hold-expiry.helper';
import { HoldRateLimiterService } from './services/hold-rate-limiter.service';
import { RowSeatState, validateHoldRules } from './validators/lonely-seat.validator';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface HoldResponseResult {
  statusCode: number;
  body: Record<string, unknown>;
}

@Injectable()
export class HoldsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly rateLimiter: HoldRateLimiterService,
    private readonly seatEventBus: SeatEventBusService,
  ) {}

  private normalizeSeatCodes(rawCodes: string[]): string[] {
    const normalized = rawCodes.map((c) => c.trim().toUpperCase()).filter(Boolean);
    if (normalized.length === 0) {
      throw new BadRequestException({
        code: 'EMPTY_SEATS',
        message: 'At least one valid seat code must be provided.',
      });
    }
    const unique = [...new Set(normalized)];
    if (unique.length !== normalized.length) {
      throw new BadRequestException({
        code: 'DUPLICATE_SEATS',
        message: 'Seat selection contains duplicate seat codes.',
      });
    }
    return unique.sort();
  }

  private hashRequest(eventId: string, seatCodes: string[], couponCode?: string): string {
    const payload = JSON.stringify({
      eventId,
      seatCodes,
      couponCode: couponCode?.trim().toUpperCase() || null,
    });
    return createHash('sha256').update(payload).digest('hex');
  }

  private generatePaymentRef(): string {
    return `PAY-${randomBytes(6).toString('hex').toUpperCase()}`;
  }

  async createHold(
    user: SessionData,
    dto: CreateHoldDto,
    idempotencyKeyRaw?: string,
    options?: { skipRateLimit?: boolean },
  ): Promise<HoldResponseResult> {
    if (!options?.skipRateLimit) {
      await this.rateLimiter.assertAllowed(user.userId);
    }

    const seatCodes = this.normalizeSeatCodes(dto.seatCodes);
    const idempotencyKey = idempotencyKeyRaw?.trim() || null;
    const now = this.clock.now();
    const emittedEvents: SeatStateEventPayload[] = [];

    try {
      const txResult = await this.prisma.$transaction(
        async (tx): Promise<HoldResponseResult> => {
          // 1. User-scoped 64-bit advisory lock BEFORE reading idempotency_keys (TC-15 race fix)
          if (idempotencyKey) {
            const lockKey = `${user.userId}:${idempotencyKey}`;
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
          }

          // 2. Resolve event, pricing config & promotions (hash against canonical UUID)
          const eventWhere = UUID_REGEX.test(dto.eventId)
            ? { id: dto.eventId }
            : { slug: dto.eventId };
          const event = await tx.event.findFirst({
            where: eventWhere,
            include: {
              pricingConfig: true,
              promotions: { where: { active: true } },
            },
          });
          if (!event || !event.pricingConfig) {
            throw new NotFoundException({ code: 'EVENT_NOT_FOUND', message: 'Event not found.' });
          }

          const requestHash = this.hashRequest(event.id, seatCodes, dto.couponCode);
          if (idempotencyKey) {
            const existingKey = await tx.idempotencyKey.findUnique({
              where: { userId_key: { userId: user.userId, key: idempotencyKey } },
            });
            if (existingKey) {
              if (existingKey.requestHash !== requestHash) {
                throw new ConflictException({
                  code: 'IDEMPOTENCY_KEY_REUSED',
                  message: 'This Idempotency-Key was already used with a different request payload.',
                });
              }
              return {
                statusCode: existingKey.statusCode,
                body: existingKey.responseBody as Record<string, unknown>,
              };
            }
          }

          const requestedSeats = await tx.seat.findMany({
            where: { eventId: event.id, seatCode: { in: seatCodes } },
            include: { section: true, row: true },
          });

          if (requestedSeats.length !== seatCodes.length) {
            const foundCodes = new Set(requestedSeats.map((s) => s.seatCode));
            const missing = seatCodes.filter((c) => !foundCodes.has(c));
            throw new BadRequestException({
              code: 'INVALID_SEATS',
              seats: missing,
              message: `Seat(s) do not belong to this event: ${missing.join(', ')}.`,
            });
          }

          // 3. Sort affected event_row IDs and lock via FOR UPDATE (C1, D1, TC-06, TC-07)
          const rowIds = [...new Set(requestedSeats.map((s) => s.rowId))].sort();
          await tx.$queryRaw`
            SELECT id
            FROM event_rows
            WHERE event_id = ${event.id}::uuid
              AND id = ANY(${rowIds}::uuid[])
            ORDER BY id
            FOR UPDATE
          `;

          // 4. Inline stale-hold expiry across locked rows BEFORE availability/lonely-seat checks (TC-14)
          const expireEvent = await expireStaleHoldsInLockedRows(tx, event.id, rowIds, now);
          if (expireEvent) {
            emittedEvents.push(expireEvent);
          }

          // 5. Check active (HELD or PAID) seats in locked rows
          const activeSeats = await tx.bookingSeat.findMany({
            where: {
              eventId: event.id,
              rowId: { in: rowIds },
              status: { in: [BookingSeatStatus.HELD, BookingSeatStatus.PAID] },
            },
            select: { seatId: true },
          });

          const activeSeatIds = new Set(activeSeats.map((s) => s.seatId));
          const takenRequested = requestedSeats
            .filter((s) => activeSeatIds.has(s.id))
            .map((s) => s.seatCode)
            .sort();

          if (takenRequested.length > 0) {
            throw new ConflictException({
              code: 'SEATS_ALREADY_TAKEN',
              seats: takenRequested,
              message: `Seat(s) already held or sold: ${takenRequested.join(', ')}.`,
            });
          }

          // 6. Validate ALL hold rules at once (MAX_SEATS_EXCEEDED + tight D2 NO_LONELY_SEAT)
          const seatsInLockedRows = await tx.seat.findMany({
            where: { eventId: event.id, rowId: { in: rowIds } },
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
          for (const s of requestedSeats) {
            const meta = rowMetaById.get(s.rowId) ?? {
              rowLabel: s.row.rowLabel,
              seatCount: s.row.seatCount,
              selected: [],
            };
            meta.selected.push(s.seatNumber);
            rowMetaById.set(s.rowId, meta);
          }

          const rowStates: RowSeatState[] = [...rowMetaById.entries()].map(([rowId, meta]) => ({
            rowLabel: meta.rowLabel,
            seatCount: meta.seatCount,
            takenSeatNumbers: [...(activeByRow.get(rowId) ?? [])],
            selectedSeatNumbers: meta.selected,
          }));

          const violations = validateHoldRules(event.maxSeatsPerBooking, seatCodes, rowStates);
          if (violations.length > 0) {
            throw new UnprocessableEntityException({
              code: 'VALIDATION_FAILED',
              violations,
              message: violations.map((v) => v.message).join(' '),
            });
          }

          // 7. Authoritative price calculation using DB-driven config & promotions
          const pricingConfig: PricingConfigInput = {
            currency: event.pricingConfig.currency,
            subunitsPerUnit: event.pricingConfig.subunitsPerUnit,
            serviceFeeBps: event.pricingConfig.serviceFeeBps,
            serviceFeeMinPoisha: event.pricingConfig.serviceFeeMinPoisha,
            serviceFeeMaxPoisha: event.pricingConfig.serviceFeeMaxPoisha,
            vatBps: event.pricingConfig.vatBps,
            payableRoundingUnitPoisha: event.pricingConfig.payableRoundingUnitPoisha,
            refundTiers: event.pricingConfig.refundTiersJson as unknown as RefundTier[],
          };

          const promotions: PromotionInput[] = event.promotions.map((p) => ({
            code: p.code,
            name: p.name,
            scope: p.scope,
            percentageBps: p.percentageBps,
            applicableSectionCodes: p.applicableSectionCodes,
            minSeats: p.minSeats,
            minSubtotalPoisha: p.minSubtotalPoisha,
            maxDiscountPoisha: p.maxDiscountPoisha,
            couponCode: p.couponCode,
            validFrom: p.validFrom,
            validUntil: p.validUntil,
            tieBreakPriority: p.tieBreakPriority,
            active: p.active,
          }));

          const seatInputs: PricingSeatInput[] = requestedSeats.map((s) => ({
            seatId: s.id,
            seatCode: s.seatCode,
            rowLabel: s.row.rowLabel,
            seatNumber: s.seatNumber,
            sectionId: s.sectionId,
            sectionCode: s.section.code,
            rowId: s.rowId,
            pricePoisha: s.section.pricePoisha,
          }));

          const priced = priceBooking(seatInputs, promotions, pricingConfig, dto.couponCode, now);
          const holdExpiresAt = new Date(now.getTime() + event.holdDurationSeconds * 1000);
          const paymentRef = this.generatePaymentRef();

          // 8. Persist booking + active booking_seats
          const booking = await tx.booking.create({
            data: {
              eventId: event.id,
              customerId: user.userId,
              customerEmail: user.email,
              paymentRef,
              status: BookingStatus.HELD,
              couponCode: dto.couponCode?.trim().toUpperCase() || null,
              pricedAt: now,
              holdExpiresAt,
              seatCount: priced.seatCount,
              grossPoisha: priced.grossPoisha,
              earlyBirdDiscountPoisha: priced.earlyBirdDiscountPoisha,
              subtotalPoisha: priced.subtotalPoisha,
              bookingDiscountCode: priced.bookingDiscountCode,
              bookingDiscountPoisha: priced.bookingDiscountPoisha,
              serviceFeePoisha: priced.serviceFeePoisha,
              vatPoisha: priced.vatPoisha,
              payablePoisha: priced.payablePoisha,
              payableBdt: priced.payableBdt,
              pricingSnapshot: priced as unknown as Prisma.InputJsonValue,
              createdAt: now,
            },
          });

          await tx.bookingSeat.createMany({
            data: priced.seats.map((line) => ({
              bookingId: booking.id,
              eventId: event.id,
              sectionId: line.sectionId,
              rowId: line.rowId,
              seatId: line.seatId,
              seatCode: line.seatCode,
              status: BookingSeatStatus.HELD,
              unitGrossPoisha: line.unitGrossPoisha,
              earlyBirdDiscountPoisha: line.earlyBirdDiscountPoisha,
              postEarlyBirdPoisha: line.postEarlyBirdPoisha,
              bookingDiscountSharePoisha: line.bookingDiscountSharePoisha,
              netPricePoisha: line.netPricePoisha,
              createdAt: now,
            })),
          });

          // 9. Transactional event_seq + seat_state_events (AVAILABLE -> HELD)
          const [{ current_seq: nextSeq }] = await tx.$queryRaw<Array<{ current_seq: number }>>`
            UPDATE events
            SET current_seq = current_seq + 1, updated_at = ${now}
            WHERE id = ${event.id}::uuid
            RETURNING current_seq
          `;

          const changes: SeatChangeItem[] = priced.seats.map((line) => ({
            seatId: line.seatId,
            seatCode: line.seatCode,
            rowId: line.rowId,
            sectionId: line.sectionId,
            status: 'HELD',
            bookingId: booking.id,
          }));

          await tx.seatStateEvent.create({
            data: {
              eventId: event.id,
              seq: nextSeq,
              reason: 'HOLD',
              changes: changes as unknown as Prisma.InputJsonValue,
              createdAt: now,
            },
          });

          emittedEvents.push({
            eventId: event.id,
            seq: nextSeq,
            reason: 'HOLD',
            changes,
            createdAt: now.toISOString(),
          });

          const responseBody = {
            bookingId: booking.id,
            eventId: event.id,
            paymentRef: booking.paymentRef,
            status: booking.status,
            serverTime: now.toISOString(),
            holdExpiresAt: holdExpiresAt.toISOString(),
            seq: nextSeq,
            seats: priced.seats.map((s) => s.seatCode),
            pricing: priced,
          };

          // 10. Save idempotency response inside the SAME transaction
          if (idempotencyKey) {
            await tx.idempotencyKey.create({
              data: {
                userId: user.userId,
                key: idempotencyKey,
                requestHash,
                statusCode: 201,
                responseBody: responseBody as unknown as Prisma.InputJsonValue,
                bookingId: booking.id,
                createdAt: now,
              },
            });
          }

          return { statusCode: 201, body: responseBody };
        },
        { maxWait: 10_000, timeout: 15_000 },
      );

      // 11. Emit post-commit seat events ONLY after DB transaction commits cleanly
      for (const ev of emittedEvents) {
        this.seatEventBus.emit(ev);
      }

      return txResult;
    } catch (err) {
      // Partial unique index safety backstop (D1): map any unexpected P2002 to 409 Conflict
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException({
          code: 'SEATS_ALREADY_TAKEN',
          seats: seatCodes,
          message: 'One or more requested seats were just taken. Please refresh and try again.',
        });
      }
      throw err;
    }
  }
}
