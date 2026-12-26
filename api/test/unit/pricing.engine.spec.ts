import {
  PricingConfigInput,
  PricingSeatInput,
  PromotionInput,
  calculateSeatRefund,
  mulDivHalfUp,
  priceBooking,
} from '../../src/modules/pricing';

const CONFIG: PricingConfigInput = {
  currency: 'BDT',
  subunitsPerUnit: 100,
  serviceFeeBps: 250,
  serviceFeeMinPoisha: 4000,
  serviceFeeMaxPoisha: 15000,
  vatBps: 500,
  payableRoundingUnitPoisha: 100,
  refundTiers: [
    { minHoursBefore: 72, rateBps: 9000 },
    { minHoursBefore: 24, rateBps: 5000 },
    { minHoursBefore: 0, rateBps: 0 },
  ],
};

const PROMOTIONS: PromotionInput[] = [
  {
    code: 'P1_EARLY_BIRD',
    name: 'Early Bird',
    scope: 'PER_SEAT',
    percentageBps: 1200,
    applicableSectionCodes: ['GOLD', 'SILVER'],
    minSeats: null,
    minSubtotalPoisha: null,
    maxDiscountPoisha: null,
    couponCode: null,
    validFrom: null,
    validUntil: new Date('2026-12-31T18:00:00.000Z'), // 2027-01-01 00:00:00 Asia/Dhaka
    tieBreakPriority: 10,
    active: true,
  },
  {
    code: 'P2_GROUP',
    name: 'Group 8%',
    scope: 'BOOKING',
    percentageBps: 800,
    applicableSectionCodes: [],
    minSeats: 4,
    minSubtotalPoisha: null,
    maxDiscountPoisha: null,
    couponCode: null,
    validFrom: null,
    validUntil: null,
    tieBreakPriority: 10,
    active: true,
  },
  {
    code: 'STAGE15',
    name: 'Coupon STAGE15',
    scope: 'BOOKING',
    percentageBps: 1500,
    applicableSectionCodes: [],
    minSeats: null,
    minSubtotalPoisha: 500000,
    maxDiscountPoisha: 60000,
    couponCode: 'STAGE15',
    validFrom: null,
    validUntil: new Date('2027-01-09T18:00:00.000Z'), // 2027-01-10 00:00:00 Asia/Dhaka
    tieBreakPriority: 20,
    active: true,
  },
];

function makeSeat(seatCode: string): PricingSeatInput {
  const [rowLabel, numStr] = seatCode.split('-');
  const seatNumber = Number(numStr);
  let sectionCode = 'SILVER';
  let pricePoisha = 127500;
  if (['A', 'B'].includes(rowLabel)) {
    sectionCode = 'VIP';
    pricePoisha = 350000;
  } else if (['C', 'D', 'E', 'F'].includes(rowLabel)) {
    sectionCode = 'GOLD';
    pricePoisha = 225000;
  }
  return {
    seatId: `seat-${seatCode}`,
    seatCode,
    rowLabel,
    seatNumber,
    sectionId: `sec-${sectionCode}`,
    sectionCode,
    rowId: `row-${rowLabel}`,
    pricePoisha,
  };
}

const X = ['C-1', 'C-2', 'G-1', 'G-2', 'G-3'].map(makeSeat);
const Y = ['A-1', 'A-2', 'A-3', 'A-4', 'A-5', 'A-6'].map(makeSeat);
const Z = ['H-1', 'H-2', 'H-3', 'H-4'].map(makeSeat);

const EVENT_START = new Date('2027-01-15T13:00:00.000Z'); // 15 Jan 2027 19:00 Asia/Dhaka

describe('mulDivHalfUp', () => {
  it('rounds half-up accurately for even and odd denominators', () => {
    expect(mulDivHalfUp(1, 1, 2)).toBe(1); // 0.5 -> 1
    expect(mulDivHalfUp(1, 2, 5)).toBe(0); // 0.4 -> 0
    expect(mulDivHalfUp(1, 3, 5)).toBe(1); // 0.6 -> 1
    expect(mulDivHalfUp(1, 1, 3)).toBe(0); // 0.333 -> 0
    expect(mulDivHalfUp(1, 2, 3)).toBe(1); // 0.666 -> 1
    expect(mulDivHalfUp(1005, 1, 10)).toBe(101); // 100.5 -> 101 (float trap safe!)
    expect(mulDivHalfUp(412896, 250, 10000)).toBe(10322); // 10322.4 -> 10322
    expect(mulDivHalfUp(423218, 500, 10000)).toBe(21161); // 21160.9 -> 21161
  });
});

describe('Pricing Engine (Part B acceptance tests)', () => {
  it('TC-08: X at 31 Dec 2026 23:59:59 Asia/Dhaka with STAGE15', () => {
    const res = priceBooking(
      X,
      PROMOTIONS,
      CONFIG,
      'STAGE15',
      new Date('2026-12-31T17:59:59.000Z'),
    );

    expect(res.earlyBirdDiscountPoisha).toBe(99900); // 999.00
    expect(res.subtotalPoisha).toBe(732600); // 7,326.00
    expect(res.bookingDiscountCode).toBe('STAGE15');
    expect(res.bookingDiscountPoisha).toBe(60000); // 600.00 wins over 586.08
    expect(res.serviceFeePoisha).toBe(15000); // 150.00 cap
    expect(res.vatPoisha).toBe(34380); // 343.80
    expect(res.payableBdt).toBe(7220);
    expect(res.payablePoisha).toBe(722000);
  });

  it('TC-09: X at 1 Jan 2027 00:00:00 Asia/Dhaka with STAGE15', () => {
    const res = priceBooking(
      X,
      PROMOTIONS,
      CONFIG,
      'STAGE15',
      new Date('2026-12-31T18:00:00.000Z'),
    );

    expect(res.earlyBirdDiscountPoisha).toBe(0);
    expect(res.subtotalPoisha).toBe(832500); // 8,325.00
    expect(res.bookingDiscountCode).toBe('P2_GROUP');
    expect(res.bookingDiscountPoisha).toBe(66600); // 666.00 wins over capped 600.00
    expect(res.serviceFeePoisha).toBe(15000); // 150.00 cap
    expect(res.vatPoisha).toBe(39045); // 390.45
    expect(res.payableBdt).toBe(8199);
    expect(res.payablePoisha).toBe(819900);
  });

  it('TC-10: Y at 1 Jan 2027 00:00:00 Asia/Dhaka with STAGE15', () => {
    const res = priceBooking(
      Y,
      PROMOTIONS,
      CONFIG,
      'STAGE15',
      new Date('2026-12-31T18:00:00.000Z'),
    );

    expect(res.bookingDiscountCode).toBe('P2_GROUP');
    expect(res.bookingDiscountPoisha).toBe(168000); // 1,680.00
    expect(res.serviceFeePoisha).toBe(15000); // 150.00 cap
    expect(res.vatPoisha).toBe(97350); // 973.50
    expect(res.payableBdt).toBe(20444);
    expect(res.payablePoisha).toBe(2044400);
  });

  it('TC-11: Z at 31 Dec 2026 23:59:59 Asia/Dhaka with STAGE15', () => {
    const res = priceBooking(
      Z,
      PROMOTIONS,
      CONFIG,
      'STAGE15',
      new Date('2026-12-31T17:59:59.000Z'),
    );

    expect(res.subtotalPoisha).toBe(448800); // 4,488.00 (below 5,000 min for coupon)
    expect(res.bookingDiscountCode).toBe('P2_GROUP');
    expect(res.bookingDiscountPoisha).toBe(35904); // 359.04
    expect(res.serviceFeePoisha).toBe(10322); // 103.22 (10322.4 half-up)
    expect(res.vatPoisha).toBe(21161); // 211.61 (21160.9 half-up)
    expect(res.payableBdt).toBe(4444);
    expect(res.payablePoisha).toBe(444400);
  });

  it('TC-12: Net prices of TC-08 booking (largest-remainder + row/seat tie-break)', () => {
    const res = priceBooking(
      X,
      PROMOTIONS,
      CONFIG,
      'STAGE15',
      new Date('2026-12-31T17:59:59.000Z'),
    );

    const byCode = new Map(res.seats.map((s) => [s.seatCode, s.netPricePoisha]));
    expect(byCode.get('C-1')).toBe(181783); // 1,817.83
    expect(byCode.get('C-2')).toBe(181784); // 1,817.84
    expect(byCode.get('G-1')).toBe(103011); // 1,030.11
    expect(byCode.get('G-2')).toBe(103011); // 1,030.11
    expect(byCode.get('G-3')).toBe(103011); // 1,030.11

    const sum = res.seats.reduce((acc, s) => acc + s.netPricePoisha, 0);
    expect(sum).toBe(672600); // 6,726.00 = subtotal - discount
  });

  it('TC-13: Refund tiers at 12 Jan 2027 19:00:00 vs 19:00:01 Asia/Dhaka', () => {
    const res = priceBooking(
      X,
      PROMOTIONS,
      CONFIG,
      'STAGE15',
      new Date('2026-12-31T17:59:59.000Z'),
    );
    const c1 = res.seats.find((s) => s.seatCode === 'C-1')!;
    const g3 = res.seats.find((s) => s.seatCode === 'G-3')!;

    // Exactly 72h before event -> 90%
    const at72h = new Date('2027-01-12T13:00:00.000Z');
    const rC1_90 = calculateSeatRefund(c1.netPricePoisha, EVENT_START, at72h, CONFIG.refundTiers);
    const rG3_90 = calculateSeatRefund(g3.netPricePoisha, EVENT_START, at72h, CONFIG.refundTiers);
    expect(rC1_90.refundPoisha).toBe(163605); // 1,636.05
    expect(rG3_90.refundPoisha).toBe(92710); // 927.10
    expect(rC1_90.refundPoisha + rG3_90.refundPoisha).toBe(256315); // 2,563.15

    // 1 second under 72h -> 50%
    const under72h = new Date('2027-01-12T13:00:01.000Z');
    const rC1_50 = calculateSeatRefund(
      c1.netPricePoisha,
      EVENT_START,
      under72h,
      CONFIG.refundTiers,
    );
    const rG3_50 = calculateSeatRefund(
      g3.netPricePoisha,
      EVENT_START,
      under72h,
      CONFIG.refundTiers,
    );
    expect(rC1_50.refundPoisha).toBe(90892); // 908.92
    expect(rG3_50.refundPoisha).toBe(51506); // 515.06
    expect(rC1_50.refundPoisha + rG3_50.refundPoisha).toBe(142398); // 1,423.98

    // Under 24h -> 0%
    const under24h = new Date('2027-01-14T13:00:01.000Z');
    expect(
      calculateSeatRefund(c1.netPricePoisha, EVENT_START, under24h, CONFIG.refundTiers)
        .refundPoisha,
    ).toBe(0);
  });

  it('breaks ties by promotion tieBreakPriority (P2 wins over P3 on equal discount)', () => {
    const tiePromos: PromotionInput[] = [
      { ...PROMOTIONS[1], percentageBps: 1000, minSeats: 1, tieBreakPriority: 10 },
      {
        ...PROMOTIONS[2],
        percentageBps: 1000,
        minSubtotalPoisha: 0,
        maxDiscountPoisha: null,
        tieBreakPriority: 20,
      },
    ];
    const res = priceBooking(
      [makeSeat('A-1')],
      tiePromos,
      CONFIG,
      'STAGE15',
      new Date('2026-12-25T00:00:00.000Z'),
    );
    expect(res.bookingDiscountCode).toBe('P2_GROUP');
  });

  it('works with a completely different DB-driven venue, section names, fee, and VAT', () => {
    const customConfig: PricingConfigInput = {
      currency: 'BDT',
      subunitsPerUnit: 100,
      serviceFeeBps: 300,
      serviceFeeMinPoisha: 5000,
      serviceFeeMaxPoisha: 20000,
      vatBps: 1000,
      payableRoundingUnitPoisha: 100,
      refundTiers: [{ minHoursBefore: 48, rateBps: 8000 }],
    };
    const customSeats: PricingSeatInput[] = [
      {
        seatId: 'balc-1',
        seatCode: 'Z-1',
        rowLabel: 'Z',
        seatNumber: 1,
        sectionId: 'sec-balc',
        sectionCode: 'BALCONY',
        rowId: 'row-Z',
        pricePoisha: 100000,
      },
    ];
    const res = priceBooking(
      customSeats,
      [],
      customConfig,
      null,
      new Date('2026-12-25T00:00:00.000Z'),
    );
    expect(res.serviceFeePoisha).toBe(5000); // clamped to custom min 50 BDT
    expect(res.vatPoisha).toBe(10500); // 10% of 105,000
    expect(res.payableBdt).toBe(1155);
  });
});
