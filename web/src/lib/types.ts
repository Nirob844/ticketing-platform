export type UserRole = 'CUSTOMER' | 'ORGANIZER';

export interface PublicUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
}

export type SeatStatus = 'AVAILABLE' | 'HELD' | 'PAID';

export interface SeatChangeItem {
  seatId: string;
  seatCode: string;
  rowId: string;
  sectionId: string;
  status: SeatStatus;
}

export interface SeatStateEvent {
  eventId: string;
  seq: number;
  reason: 'HOLD' | 'EXPIRE' | 'PAID' | 'LATE_RECLAIM' | 'CANCEL';
  createdAt: string;
  changes: SeatChangeItem[];
}

export interface SeatEventsResponse {
  eventId: string;
  currentSeq: number;
  requiresSnapshot: boolean;
  events: SeatStateEvent[];
}

export interface ValidationViolation {
  rule_id: string;
  seats: string[];
  message: string;
}

export interface ApiErrorBody {
  statusCode?: number;
  code?: string;
  message?: string | string[];
  seats?: string[];
  violations?: ValidationViolation[];
}

export interface RefundTier {
  minHoursBefore: number;
  rateBps: number;
}

export interface EventSummary {
  id: string;
  slug: string;
  title: string;
  description: string;
  startsAt: string;
  timezone: string;
  maxSeatsPerBooking: number;
  holdDurationSeconds: number;
  venue: {
    id: string;
    name: string;
    city: string;
    timezone?: string;
  };
  sections: Array<{
    id: string;
    code: string;
    name: string;
    pricePoisha: number;
    displayOrder: number;
  }>;
}

export interface EventSeatMapSeat {
  id: string;
  seatCode: string;
  seatNumber: number;
  status: SeatStatus;
  heldByMe: boolean;
  holdExpiresAt: string | null;
}

export interface EventSeatMapResponse {
  serverTime: string;
  currentSeq: number;
  event: {
    id: string;
    slug: string;
    title: string;
    description: string;
    startsAt: string;
    timezone: string;
    maxSeatsPerBooking: number;
    holdDurationSeconds: number;
    venue: {
      id: string;
      name: string;
      city: string;
    };
    pricingConfig: {
      currency: string;
      subunitsPerUnit: number;
      serviceFeeBps: number;
      serviceFeeMinPoisha: number;
      serviceFeeMaxPoisha: number;
      vatBps: number;
      payableRoundingUnitPoisha: number;
      refundTiers: RefundTier[];
    } | null;
    promotions: Array<{
      code: string;
      name: string;
      scope: 'PER_SEAT' | 'BOOKING';
      percentageBps: number;
      applicableSectionCodes: string[];
      minSeats: number | null;
      minSubtotalPoisha: number | null;
      maxDiscountPoisha: number | null;
      requiresCoupon: boolean;
      validFrom: string | null;
      validUntil: string | null;
    }>;
  };
  sections: Array<{
    id: string;
    code: string;
    name: string;
    pricePoisha: number;
    rows: Array<{
      id: string;
      rowLabel: string;
      seatCount: number;
      seats: EventSeatMapSeat[];
    }>;
  }>;
}

export type BookingStatus =
  | 'HELD'
  | 'EXPIRED'
  | 'PAID'
  | 'PARTIALLY_REFUNDED'
  | 'CANCELLED'
  | 'PAYMENT_FAILED'
  | 'LATE_PAYMENT_REFUND_REQUIRED'
  | 'AMOUNT_MISMATCH';

export interface BookingSeatDetail {
  id: string;
  seatId: string;
  seatCode: string;
  sectionCode?: string;
  sectionName?: string;
  status: 'HELD' | 'EXPIRED' | 'PAID' | 'CANCELLED';
  unitGrossPoisha?: number;
  earlyBirdDiscountPoisha?: number;
  postEarlyBirdPoisha?: number;
  bookingDiscountSharePoisha?: number;
  netPricePoisha: number;
  refundPoisha: number;
  refundRateBps: number | null;
  cancelledAt: string | null;
}

export interface TicketDetail {
  id: string;
  bookingSeatId?: string;
  seatId: string;
  ticketCode: string;
  status: 'ACTIVE' | 'VOID';
  issuedAt: string;
  voidedAt: string | null;
}

export interface BookingDetail {
  id: string;
  eventId: string;
  customerEmail?: string;
  paymentRef: string;
  status: BookingStatus;
  couponCode: string | null;
  pricedAt?: string;
  holdExpiresAt: string;
  paidAt: string | null;
  cancelledAt: string | null;
  seatCount: number;
  grossPoisha: number;
  earlyBirdDiscountPoisha: number;
  subtotalPoisha: number;
  bookingDiscountCode: string | null;
  bookingDiscountPoisha: number;
  serviceFeePoisha: number;
  vatPoisha: number;
  payablePoisha: number;
  payableBdt: number;
  totalRefundedPoisha: number;
  failureReason: string | null;
  createdAt: string;
  event: {
    id: string;
    slug: string;
    title: string;
    startsAt: string;
    timezone: string;
    venue?: { id: string; name: string; city: string };
    refundTiers?: RefundTier[];
  };
  seats: BookingSeatDetail[];
  tickets: TicketDetail[];
}
