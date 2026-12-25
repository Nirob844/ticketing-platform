import { compareSeatPosition, mulDivHalfUp } from './math.util';
import {
  BookingPricingResult,
  PricingConfigInput,
  PricingSeatInput,
  PromotionInput,
  RefundTier,
  SeatPricingBreakdown,
  SeatRefundResult,
} from './pricing.types';

const BPS_DENOMINATOR = 10_000;
const MS_PER_HOUR = 60 * 60 * 1000;

function isWithinWindow(atMs: number, promo: PromotionInput): boolean {
  if (!promo.active) return false;
  if (promo.validFrom && atMs < promo.validFrom.getTime()) return false;
  if (promo.validUntil && atMs >= promo.validUntil.getTime()) return false;
  return true;
}

function matchesSection(sectionCode: string, applicableSectionCodes: string[]): boolean {
  // Empty array [] means the promotion applies to ALL sections.
  if (applicableSectionCodes.length === 0) return true;
  return applicableSectionCodes.includes(sectionCode);
}

/**
 * Pure, DB-free, clock-free pricing engine.
 * All monetary amounts are safe integer poisha (no floats, no BigInt).
 * Zero hardcoded section names, rates, caps, thresholds, or cutoff dates.
 */
export function priceBooking(
  seats: PricingSeatInput[],
  promotions: PromotionInput[],
  pricingConfig: PricingConfigInput,
  couponCode: string | null | undefined,
  at: Date,
): BookingPricingResult {
  if (seats.length === 0) {
    throw new Error('Cannot price an empty seat selection');
  }

  const atMs = at.getTime();
  if (Number.isNaN(atMs)) {
    throw new Error('Invalid pricing timestamp');
  }

  const normalizedCoupon = couponCode?.trim().toUpperCase() || null;

  // Deterministic ordering by row label, then seat number
  const orderedSeats = [...seats].sort(compareSeatPosition);

  // Step 1 & 2: Gross + Per-seat promotion (e.g. Early Bird)
  const seatLines: SeatPricingBreakdown[] = orderedSeats.map((seat) => {
    let bestSeatDiscount = 0;
    let bestSeatPromoCode: string | null = null;
    let bestPriority = Number.POSITIVE_INFINITY;

    for (const promo of promotions) {
      if (promo.scope !== 'PER_SEAT') continue;
      if (!isWithinWindow(atMs, promo)) continue;
      if (!matchesSection(seat.sectionCode, promo.applicableSectionCodes)) continue;
      if (promo.couponCode !== null) {
        if (!normalizedCoupon || normalizedCoupon !== promo.couponCode.toUpperCase()) continue;
      }

      let discount = mulDivHalfUp(seat.pricePoisha, promo.percentageBps, BPS_DENOMINATOR);
      if (promo.maxDiscountPoisha !== null && discount > promo.maxDiscountPoisha) {
        discount = promo.maxDiscountPoisha;
      }

      if (
        discount > bestSeatDiscount ||
        (discount === bestSeatDiscount && discount > 0 && promo.tieBreakPriority < bestPriority)
      ) {
        bestSeatDiscount = discount;
        bestSeatPromoCode = promo.code;
        bestPriority = promo.tieBreakPriority;
      }
    }

    const postEarlyBirdPoisha = seat.pricePoisha - bestSeatDiscount;
    return {
      seatId: seat.seatId,
      seatCode: seat.seatCode,
      rowLabel: seat.rowLabel,
      seatNumber: seat.seatNumber,
      sectionId: seat.sectionId,
      sectionCode: seat.sectionCode,
      rowId: seat.rowId,
      unitGrossPoisha: seat.pricePoisha,
      earlyBirdPromoCode: bestSeatPromoCode,
      earlyBirdDiscountPoisha: bestSeatDiscount,
      postEarlyBirdPoisha,
      bookingDiscountSharePoisha: 0,
      netPricePoisha: postEarlyBirdPoisha,
    };
  });

  const grossPoisha = seatLines.reduce((sum, s) => sum + s.unitGrossPoisha, 0);
  const earlyBirdDiscountPoisha = seatLines.reduce((sum, s) => sum + s.earlyBirdDiscountPoisha, 0);
  const subtotalPoisha = grossPoisha - earlyBirdDiscountPoisha;

  // Step 3: Single best booking-level discount (on tie, lower tieBreakPriority wins)
  let bestBookingPromo: PromotionInput | null = null;
  let bestBookingDiscount = 0;

  for (const promo of promotions) {
    if (promo.scope !== 'BOOKING') continue;
    if (!isWithinWindow(atMs, promo)) continue;
    if (promo.minSeats !== null && seatLines.length < promo.minSeats) continue;
    if (promo.minSubtotalPoisha !== null && subtotalPoisha < promo.minSubtotalPoisha) continue;
    if (promo.couponCode !== null) {
      if (!normalizedCoupon || normalizedCoupon !== promo.couponCode.toUpperCase()) continue;
    }

    let eligibleBase = subtotalPoisha;
    if (promo.applicableSectionCodes.length > 0) {
      eligibleBase = seatLines
        .filter((s) => matchesSection(s.sectionCode, promo.applicableSectionCodes))
        .reduce((sum, s) => sum + s.postEarlyBirdPoisha, 0);
    }

    let discount = mulDivHalfUp(eligibleBase, promo.percentageBps, BPS_DENOMINATOR);
    if (promo.maxDiscountPoisha !== null && discount > promo.maxDiscountPoisha) {
      discount = promo.maxDiscountPoisha;
    }

    if (
      discount > bestBookingDiscount ||
      (discount === bestBookingDiscount &&
        discount > 0 &&
        bestBookingPromo !== null &&
        promo.tieBreakPriority < bestBookingPromo.tieBreakPriority)
    ) {
      bestBookingDiscount = discount;
      bestBookingPromo = promo;
    }
  }

  const bookingDiscountCode = bestBookingPromo ? bestBookingPromo.code : null;
  const bookingDiscountPoisha = bestBookingDiscount;
  const afterDiscountPoisha = subtotalPoisha - bookingDiscountPoisha;

  // Proportional net price per seat: floor each share, distribute leftover poisha (+1 each)
  // to seats with largest remainders (tie: earlier seat by row, then seat number).
  if (bookingDiscountPoisha > 0 && subtotalPoisha > 0) {
    const shares = seatLines.map((line) => {
      const numerator = bookingDiscountPoisha * line.postEarlyBirdPoisha;
      return {
        line,
        share: Math.floor(numerator / subtotalPoisha),
        remainder: numerator % subtotalPoisha,
      };
    });

    const flooredSum = shares.reduce((sum, item) => sum + item.share, 0);
    const leftover = bookingDiscountPoisha - flooredSum;

    const ranked = [...shares].sort((a, b) => {
      if (b.remainder !== a.remainder) {
        return b.remainder - a.remainder;
      }
      return compareSeatPosition(a.line, b.line);
    });

    for (let i = 0; i < leftover; i += 1) {
      ranked[i].share += 1;
    }

    for (const item of shares) {
      item.line.bookingDiscountSharePoisha = item.share;
      item.line.netPricePoisha = item.line.postEarlyBirdPoisha - item.share;
    }
  }

  // Step 4: Service fee (percentage of subtotal - discount, clamped to [min, max])
  const rawFee = mulDivHalfUp(
    afterDiscountPoisha,
    pricingConfig.serviceFeeBps,
    BPS_DENOMINATOR,
  );
  const serviceFeePoisha = Math.min(
    Math.max(rawFee, pricingConfig.serviceFeeMinPoisha),
    pricingConfig.serviceFeeMaxPoisha,
  );

  // Step 5: VAT (percentage of subtotal - discount + service fee)
  const vatBasePoisha = afterDiscountPoisha + serviceFeePoisha;
  const vatPoisha = mulDivHalfUp(vatBasePoisha, pricingConfig.vatBps, BPS_DENOMINATOR);

  // Step 6: Payable rounded half-up to configured rounding unit (whole BDT = 100 poisha)
  const preRoundPayablePoisha = vatBasePoisha + vatPoisha;
  const roundingUnit = pricingConfig.payableRoundingUnitPoisha;
  const payableUnits = mulDivHalfUp(preRoundPayablePoisha, 1, roundingUnit);
  const payablePoisha = payableUnits * roundingUnit;
  const payableBdt = Math.floor(payablePoisha / pricingConfig.subunitsPerUnit);

  return {
    currency: pricingConfig.currency,
    atIso: at.toISOString(),
    couponCodeApplied: bestBookingPromo?.couponCode ? normalizedCoupon : null,
    seatCount: seatLines.length,
    grossPoisha,
    earlyBirdDiscountPoisha,
    subtotalPoisha,
    bookingDiscountCode,
    bookingDiscountPoisha,
    afterDiscountPoisha,
    serviceFeePoisha,
    vatPoisha,
    preRoundPayablePoisha,
    payablePoisha,
    payableBdt,
    seats: seatLines,
  };
}

/**
 * Computes the refund for a single paid seat based on DB-configured refund tiers.
 * Service fee and VAT are non-refundable; percentage applies strictly to netPricePoisha.
 */
export function calculateSeatRefund(
  netPricePoisha: number,
  eventStartsAt: Date,
  cancelledAt: Date,
  refundTiers: RefundTier[],
): SeatRefundResult {
  const diffMs = eventStartsAt.getTime() - cancelledAt.getTime();
  const hoursBeforeEvent = diffMs / MS_PER_HOUR;

  // Pick the highest applicable tier using exact integer ms comparison to avoid float drift
  // (e.g. 72 hours = 259,200,000 ms exactly).
  const sortedTiers = [...refundTiers].sort((a, b) => b.minHoursBefore - a.minHoursBefore);
  let matchedRateBps = 0;

  for (const tier of sortedTiers) {
    const thresholdMs = tier.minHoursBefore * MS_PER_HOUR;
    if (diffMs >= thresholdMs) {
      matchedRateBps = tier.rateBps;
      break;
    }
  }

  return {
    hoursBeforeEvent,
    refundRateBps: matchedRateBps,
    refundPoisha: mulDivHalfUp(netPricePoisha, matchedRateBps, BPS_DENOMINATOR),
  };
}
