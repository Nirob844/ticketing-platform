export type PricingPromotionScope = 'PER_SEAT' | 'BOOKING';

export interface RefundTier {
  minHoursBefore: number;
  rateBps: number; // 9000 = 90%, 5000 = 50%, 0 = 0%
}

export interface PricingConfigInput {
  currency: string;
  subunitsPerUnit: number; // 100 poisha per BDT
  serviceFeeBps: number;
  serviceFeeMinPoisha: number;
  serviceFeeMaxPoisha: number;
  vatBps: number;
  payableRoundingUnitPoisha: number; // 100 = whole BDT
  refundTiers: RefundTier[];
}

export interface PromotionInput {
  code: string;
  name: string;
  scope: PricingPromotionScope;
  percentageBps: number;
  applicableSectionCodes: string[]; // empty [] means all sections
  minSeats: number | null;
  minSubtotalPoisha: number | null;
  maxDiscountPoisha: number | null;
  couponCode: string | null;
  validFrom: Date | null;
  validUntil: Date | null; // exclusive upper bound (< validUntil)
  tieBreakPriority: number; // lower number wins ties
  active: boolean;
}

export interface PricingSeatInput {
  seatId: string;
  seatCode: string;
  rowLabel: string;
  seatNumber: number;
  sectionId: string;
  sectionCode: string;
  rowId: string;
  pricePoisha: number;
}

export interface SeatPricingBreakdown {
  seatId: string;
  seatCode: string;
  rowLabel: string;
  seatNumber: number;
  sectionId: string;
  sectionCode: string;
  rowId: string;
  unitGrossPoisha: number;
  earlyBirdPromoCode: string | null;
  earlyBirdDiscountPoisha: number;
  postEarlyBirdPoisha: number;
  bookingDiscountSharePoisha: number;
  netPricePoisha: number;
}

export interface BookingPricingResult {
  currency: string;
  atIso: string;
  couponCodeApplied: string | null;
  seatCount: number;
  grossPoisha: number;
  earlyBirdDiscountPoisha: number;
  subtotalPoisha: number;
  bookingDiscountCode: string | null;
  bookingDiscountPoisha: number;
  afterDiscountPoisha: number;
  serviceFeePoisha: number;
  vatPoisha: number;
  preRoundPayablePoisha: number;
  payablePoisha: number;
  payableBdt: number;
  seats: SeatPricingBreakdown[];
}

export interface SeatRefundResult {
  hoursBeforeEvent: number;
  refundRateBps: number;
  refundPoisha: number;
}
