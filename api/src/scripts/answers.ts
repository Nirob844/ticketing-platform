import {
  computeWebhookSignature,
  verifyWebhookSignature,
} from '../modules/payments/utils/webhook-signature.util';
import {
  PricingConfigInput,
  PricingSeatInput,
  PromotionInput,
  calculateSeatRefund,
  priceBooking,
} from '../modules/pricing';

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
    validUntil: new Date('2026-12-31T18:00:00.000Z'),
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
    validUntil: new Date('2027-01-09T18:00:00.000Z'),
    tieBreakPriority: 20,
    active: true,
  },
];

const EVENT_START = new Date('2027-01-15T13:00:00.000Z'); // 15 Jan 2027 19:00 Asia/Dhaka

const SECTIONS = [
  { code: 'VIP', total: 20, pricePoisha: 350000, rows: ['A', 'B'] },
  { code: 'GOLD', total: 48, pricePoisha: 225000, rows: ['C', 'D', 'E', 'F'] },
  { code: 'SILVER', total: 90, pricePoisha: 127500, rows: ['G', 'H', 'J', 'K', 'L', 'M'] },
];

function makeSeat(seatCode: string): PricingSeatInput {
  const [rowLabel, numStr] = seatCode.split('-');
  const sec = SECTIONS.find((s) => s.rows.includes(rowLabel));
  if (!sec) throw new Error(`Unknown row for seat ${seatCode}`);
  return {
    seatId: seatCode,
    seatCode,
    rowLabel,
    seatNumber: Number(numStr),
    sectionId: sec.code,
    sectionCode: sec.code,
    rowId: rowLabel,
    pricePoisha: sec.pricePoisha,
  };
}

function toDhakaDate(utc: Date): string {
  const dhakaMs = utc.getTime() + 6 * 60 * 60 * 1000;
  return new Date(dhakaMs).toISOString().slice(0, 10);
}

function fmtPoisha(p: number): string {
  return (p / 100).toFixed(2);
}

const APPENDIX_B = [
  { id: 'B1', at: '2026-12-30T17:45:00Z', seats: ['A-1', 'A-2'], coupon: null },
  { id: 'B2', at: '2026-12-30T18:15:00Z', seats: ['C-1', 'C-2', 'C-3', 'C-4'], coupon: 'STAGE15' },
  { id: 'B3', at: '2026-12-31T17:59:59Z', seats: ['G-1', 'G-2', 'G-3'], coupon: 'STAGE15' },
  { id: 'B4', at: '2026-12-31T18:00:00Z', seats: ['G-4', 'G-5', 'G-6'], coupon: 'STAGE15' },
  { id: 'B5', at: '2027-01-09T18:00:00Z', seats: ['D-5', 'D-6', 'D-7', 'H-8'], coupon: 'STAGE15' },
  { id: 'B6', at: '2027-01-10T06:30:00Z', seats: ['A-3', 'A-4', 'A-5', 'A-6', 'A-7', 'A-8'], coupon: null },
];

const results = APPENDIX_B.map((b) => {
  const at = new Date(b.at);
  const priced = priceBooking(b.seats.map(makeSeat), PROMOTIONS, CONFIG, b.coupon, at);
  return { ...b, at, utcDate: b.at.slice(0, 10), dhakaDate: toDhakaDate(at), priced };
});

// eslint-disable-next-line no-console
console.log('=== Q1: Payable per Booking (B1-B6) ===');
let totalPayableBdt = 0;
for (const r of results) {
  totalPayableBdt += r.priced.payableBdt;
  // eslint-disable-next-line no-console
  console.log(`${r.id}: ${r.priced.payableBdt} BDT (pre-round: ${fmtPoisha(r.priced.preRoundPayablePoisha)})`);
}
// eslint-disable-next-line no-console
console.log(`TOTAL: ${totalPayableBdt} BDT\n`);

// eslint-disable-next-line no-console
console.log('=== Q2: Revenue per Business Day (Asia/Dhaka vs UTC) ===');
const byDay = new Map<string, number>();
const wrongUtcDays: string[] = [];
for (const r of results) {
  byDay.set(r.dhakaDate, (byDay.get(r.dhakaDate) ?? 0) + r.priced.payableBdt);
  if (r.utcDate !== r.dhakaDate) {
    wrongUtcDays.push(`${r.id} (UTC ${r.utcDate} -> Dhaka ${r.dhakaDate})`);
  }
}
for (const [day, rev] of [...byDay.entries()].sort()) {
  // eslint-disable-next-line no-console
  console.log(`${day}: ${rev} BDT`);
}
// eslint-disable-next-line no-console
console.log(`Wrong day if grouped by UTC: ${wrongUtcDays.join(', ')}\n`);

// eslint-disable-next-line no-console
console.log('=== Q3: B5 Step-by-Step Breakdown ===');
const b5 = results.find((r) => r.id === 'B5')!.priced;
// eslint-disable-next-line no-console
console.log(
  JSON.stringify(
    {
      gross: fmtPoisha(b5.grossPoisha),
      earlyBird: fmtPoisha(b5.earlyBirdDiscountPoisha),
      subtotal: fmtPoisha(b5.subtotalPoisha),
      discountCode: b5.bookingDiscountCode,
      discount: fmtPoisha(b5.bookingDiscountPoisha),
      afterDiscount: fmtPoisha(b5.afterDiscountPoisha),
      serviceFee: fmtPoisha(b5.serviceFeePoisha),
      vat: fmtPoisha(b5.vatPoisha),
      preRoundPayable: fmtPoisha(b5.preRoundPayablePoisha),
      payableBdt: b5.payableBdt,
      reasonStage15Skipped: '2027-01-09T18:00:00Z = 2027-01-10T00:00:00+06:00 (not < cutoff)',
    },
    null,
    2,
  ),
);

// eslint-disable-next-line no-console
console.log('\n=== Q4: B2 Cancels C-3 & C-4 at 2027-01-12T13:00:01Z ===');
const b2 = results.find((r) => r.id === 'B2')!.priced;
const cancelAt = new Date('2027-01-12T13:00:01Z');
const c3 = b2.seats.find((s) => s.seatCode === 'C-3')!;
const c4 = b2.seats.find((s) => s.seatCode === 'C-4')!;
const rc3 = calculateSeatRefund(c3.netPricePoisha, EVENT_START, cancelAt, CONFIG.refundTiers);
const rc4 = calculateSeatRefund(c4.netPricePoisha, EVENT_START, cancelAt, CONFIG.refundTiers);
// eslint-disable-next-line no-console
console.log(
  `C-3 net=${fmtPoisha(c3.netPricePoisha)} refund=${fmtPoisha(rc3.refundPoisha)} (${rc3.refundRateBps / 100}%) | C-4 net=${fmtPoisha(c4.netPricePoisha)} refund=${fmtPoisha(rc4.refundPoisha)} (${rc4.refundRateBps / 100}%) | Total=${fmtPoisha(rc3.refundPoisha + rc4.refundPoisha)} BDT`,
);

// eslint-disable-next-line no-console
console.log('\n=== Q5: Occupancy per Section after Q4 ===');
const cancelledSet = new Set(['C-3', 'C-4']);
for (const sec of SECTIONS) {
  let sold = 0;
  for (const r of results) {
    for (const s of r.priced.seats) {
      if (s.sectionCode === sec.code && !(r.id === 'B2' && cancelledSet.has(s.seatCode))) {
        sold += 1;
      }
    }
  }
  const pct = ((sold / sec.total) * 100).toFixed(2);
  // eslint-disable-next-line no-console
  console.log(`${sec.code}: ${sold}/${sec.total} (${pct}%)`);
}

// eslint-disable-next-line no-console
console.log('\n=== Q7: Appendix C Webhook Signature Verification & Example 2 ===');
const webhookSecret = 'whsec_fullstack_test';
const ex1Ts = '1798700000';
const ex1Body =
  '{"event_id":"evt_1001","type":"payment.succeeded","payment_ref":"PAY-1001","amount":7220}';
const ex1Expected = '80b3d49b457bfe360e0575fcdb493bc3e406db312494266eddb9018c71d6d7d4';
const ex1Actual = computeWebhookSignature(webhookSecret, ex1Ts, ex1Body);
const ex1Valid = verifyWebhookSignature(webhookSecret, ex1Ts, ex1Body, ex1Expected);
// eslint-disable-next-line no-console
console.log(`Example 1 valid=${ex1Valid} signature=${ex1Actual}`);

const ex2Ts = '1798700300';
const ex2Body =
  '{"event_id":"evt_1002","type":"payment.failed","payment_ref":"PAY-1002","amount":4060}';
const ex2Sig = computeWebhookSignature(webhookSecret, ex2Ts, ex2Body);
// eslint-disable-next-line no-console
console.log(`Example 2 (Q7) X-Timestamp=${ex2Ts} X-Signature=${ex2Sig}`);
