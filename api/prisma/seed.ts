import {
  BookingSeatStatus,
  BookingStatus,
  EventStatus,
  PrismaClient,
  PromotionScope,
  TicketStatus,
  UserRole,
} from '@prisma/client';
import { hashPassword } from '../src/modules/auth/utils/password.util';

const prisma = new PrismaClient();

// Local exact half-up helper for seeding Appendix B bookings.
// (Canonical pricing engine in src/modules/pricing/ will be built in Step 2 after committing C2.)
function mulDivHalfUp(value: number, numerator: number, denominator: number): number {
  const prod = value * numerator;
  const q = Math.floor(prod / denominator);
  const r = prod % denominator;
  return r * 2 >= denominator ? q + 1 : q;
}

interface SeedSeatInput {
  seatId: string;
  seatCode: string;
  rowLabel: string;
  seatNumber: number;
  sectionId: string;
  sectionCode: string;
  rowId: string;
  pricePoisha: number;
}

interface SeedPricingRule {
  code: string;
  scope: PromotionScope;
  percentageBps: number;
  applicableSectionCodes: string[];
  minSeats: number | null;
  minSubtotalPoisha: number | null;
  maxDiscountPoisha: number | null;
  couponCode: string | null;
  validUntil: Date | null;
  tieBreakPriority: number;
}

interface SeedPricingConfig {
  serviceFeeBps: number;
  serviceFeeMinPoisha: number;
  serviceFeeMaxPoisha: number;
  vatBps: number;
  payableRoundingUnitPoisha: number;
}

function computeSeedBookingPricing(
  seats: SeedSeatInput[],
  promotions: SeedPricingRule[],
  config: SeedPricingConfig,
  couponCode: string | null,
  at: Date,
) {
  const atMs = at.getTime();
  const seatLines = seats.map((s) => {
    const ebPromo = promotions.find(
      (p) =>
        p.scope === PromotionScope.PER_SEAT &&
        (p.applicableSectionCodes.length === 0 || p.applicableSectionCodes.includes(s.sectionCode)) &&
        (!p.validUntil || atMs < p.validUntil.getTime()),
    );
    const earlyBirdDiscountPoisha = ebPromo ? mulDivHalfUp(s.pricePoisha, ebPromo.percentageBps, 10000) : 0;
    return {
      ...s,
      unitGrossPoisha: s.pricePoisha,
      earlyBirdDiscountPoisha,
      postEarlyBirdPoisha: s.pricePoisha - earlyBirdDiscountPoisha,
      bookingDiscountSharePoisha: 0,
      netPricePoisha: s.pricePoisha - earlyBirdDiscountPoisha,
    };
  });

  const grossPoisha = seatLines.reduce((acc, s) => acc + s.unitGrossPoisha, 0);
  const earlyBirdDiscountPoisha = seatLines.reduce((acc, s) => acc + s.earlyBirdDiscountPoisha, 0);
  const subtotalPoisha = grossPoisha - earlyBirdDiscountPoisha;

  let bestPromo: SeedPricingRule | null = null;
  let bestDiscount = 0;

  for (const p of promotions) {
    if (p.scope !== PromotionScope.BOOKING) continue;
    if (p.validUntil && atMs >= p.validUntil.getTime()) continue;
    if (p.minSeats !== null && seats.length < p.minSeats) continue;
    if (p.minSubtotalPoisha !== null && subtotalPoisha < p.minSubtotalPoisha) continue;
    if (p.couponCode !== null) {
      if (!couponCode || couponCode.toUpperCase() !== p.couponCode.toUpperCase()) continue;
    }

    let discount = mulDivHalfUp(subtotalPoisha, p.percentageBps, 10000);
    if (p.maxDiscountPoisha !== null && discount > p.maxDiscountPoisha) {
      discount = p.maxDiscountPoisha;
    }

    if (
      discount > bestDiscount ||
      (discount === bestDiscount &&
        discount > 0 &&
        bestPromo !== null &&
        p.tieBreakPriority < bestPromo.tieBreakPriority)
    ) {
      bestDiscount = discount;
      bestPromo = p;
    }
  }

  const bookingDiscountPoisha = bestDiscount;
  const bookingDiscountCode = bestPromo ? bestPromo.code : null;
  const afterDiscountPoisha = subtotalPoisha - bookingDiscountPoisha;

  // Largest-remainder proportional split of booking discount across seats
  if (bookingDiscountPoisha > 0 && subtotalPoisha > 0) {
    const shares = seatLines.map((s) => {
      const numerator = bookingDiscountPoisha * s.postEarlyBirdPoisha;
      return {
        line: s,
        floorShare: Math.floor(numerator / subtotalPoisha),
        remainder: numerator % subtotalPoisha,
      };
    });
    const flooredTotal = shares.reduce((acc, x) => acc + x.floorShare, 0);
    const leftover = bookingDiscountPoisha - flooredTotal;

    const sortedByRem = [...shares].sort((a, b) => {
      if (b.remainder !== a.remainder) return b.remainder - a.remainder;
      if (a.line.rowLabel !== b.line.rowLabel) return a.line.rowLabel.localeCompare(b.line.rowLabel);
      return a.line.seatNumber - b.line.seatNumber;
    });

    for (let i = 0; i < leftover; i += 1) {
      sortedByRem[i].floorShare += 1;
    }

    for (const item of shares) {
      item.line.bookingDiscountSharePoisha = item.floorShare;
      item.line.netPricePoisha = item.line.postEarlyBirdPoisha - item.floorShare;
    }
  }

  const rawFee = mulDivHalfUp(afterDiscountPoisha, config.serviceFeeBps, 10000);
  const serviceFeePoisha = Math.min(
    Math.max(rawFee, config.serviceFeeMinPoisha),
    config.serviceFeeMaxPoisha,
  );
  const vatPoisha = mulDivHalfUp(afterDiscountPoisha + serviceFeePoisha, config.vatBps, 10000);
  const preRoundPayable = afterDiscountPoisha + serviceFeePoisha + vatPoisha;
  const payableUnits = mulDivHalfUp(preRoundPayable, 1, config.payableRoundingUnitPoisha);
  const payablePoisha = payableUnits * config.payableRoundingUnitPoisha;
  const payableBdt = Math.floor(payablePoisha / 100);

  return {
    seatLines,
    grossPoisha,
    earlyBirdDiscountPoisha,
    subtotalPoisha,
    bookingDiscountCode,
    bookingDiscountPoisha,
    serviceFeePoisha,
    vatPoisha,
    payablePoisha,
    payableBdt,
  };
}

function seatRange(row: string, from: number, to: number): string[] {
  const result: string[] = [];
  for (let n = from; n <= to; n += 1) {
    result.push(`${row}-${n}`);
  }
  return result;
}

async function seed(): Promise<void> {
  // 1. Seed Users (Organizer + 2 Customers)
  const organizer = await prisma.user.upsert({
    where: { email: 'organizer@ticketing.local' },
    update: {},
    create: {
      email: 'organizer@ticketing.local',
      fullName: 'Dhaka Events Organizer',
      passwordHash: hashPassword('Organizer123!'),
      role: UserRole.ORGANIZER,
    },
  });

  const customer = await prisma.user.upsert({
    where: { email: 'customer@ticketing.local' },
    update: {},
    create: {
      email: 'customer@ticketing.local',
      fullName: 'Demo Customer',
      passwordHash: hashPassword('Customer123!'),
      role: UserRole.CUSTOMER,
    },
  });

  await prisma.user.upsert({
    where: { email: 'customer2@ticketing.local' },
    update: {},
    create: {
      email: 'customer2@ticketing.local',
      fullName: 'Second Customer',
      passwordHash: hashPassword('Customer123!'),
      role: UserRole.CUSTOMER,
    },
  });

  // 2. Seed Venue (Appendix A)
  const existingVenue = await prisma.venue.findFirst({
    where: { name: 'ICCB Hall 4', city: 'Dhaka' },
  });
  const venue =
    existingVenue ??
    (await prisma.venue.create({
      data: {
        name: 'ICCB Hall 4',
        city: 'Dhaka',
        timezone: 'Asia/Dhaka',
      },
    }));

  // 3. Seed Event: Dhaka Winter Concert — 15 Jan 2027, 19:00 Asia/Dhaka (= 13:00Z)
  const event = await prisma.event.upsert({
    where: { slug: 'dhaka-winter-concert' },
    update: {},
    create: {
      venueId: venue.id,
      organizerId: organizer.id,
      slug: 'dhaka-winter-concert',
      title: 'Dhaka Winter Concert',
      description: 'Live winter concert at ICCB Hall 4, Dhaka.',
      startsAt: new Date('2027-01-15T13:00:00.000Z'),
      timezone: 'Asia/Dhaka',
      maxSeatsPerBooking: 6,
      holdDurationSeconds: 480,
      status: EventStatus.PUBLISHED,
      isTestEvent: false,
    },
  });

  // 4. Event Pricing Config (100% DB-driven)
  const pricingConfigData = {
    currency: 'BDT',
    subunitsPerUnit: 100,
    serviceFeeBps: 250, // 2.5%
    serviceFeeMinPoisha: 4000, // 40 BDT
    serviceFeeMaxPoisha: 15000, // 150 BDT
    vatBps: 500, // 5%
    payableRoundingUnitPoisha: 100, // whole BDT
    refundTiersJson: [
      { minHoursBefore: 72, rateBps: 9000 },
      { minHoursBefore: 24, rateBps: 5000 },
      { minHoursBefore: 0, rateBps: 0 },
    ],
  };

  await prisma.eventPricingConfig.upsert({
    where: { eventId: event.id },
    update: {},
    create: {
      eventId: event.id,
      ...pricingConfigData,
    },
  });

  // 5. Promotions (100% DB-driven: P1 Early Bird, P2 Group, P3 STAGE15)
  const promoDefs: Array<{
    code: string;
    name: string;
    scope: PromotionScope;
    percentageBps: number;
    applicableSectionCodes: string[];
    minSeats: number | null;
    minSubtotalPoisha: number | null;
    maxDiscountPoisha: number | null;
    couponCode: string | null;
    validFrom: Date | null;
    validUntil: Date | null;
    tieBreakPriority: number;
  }> = [
    {
      code: 'P1_EARLY_BIRD',
      name: 'Early Bird (12% off Gold & Silver)',
      scope: PromotionScope.PER_SEAT,
      percentageBps: 1200,
      applicableSectionCodes: ['GOLD', 'SILVER'],
      minSeats: null,
      minSubtotalPoisha: null,
      maxDiscountPoisha: null,
      couponCode: null,
      validFrom: null,
      validUntil: new Date('2026-12-31T18:00:00.000Z'), // 2027-01-01 00:00:00 Asia/Dhaka
      tieBreakPriority: 10,
    },
    {
      code: 'P2_GROUP',
      name: 'Group Discount (8% off 4+ seats)',
      scope: PromotionScope.BOOKING,
      percentageBps: 800,
      applicableSectionCodes: [],
      minSeats: 4,
      minSubtotalPoisha: null,
      maxDiscountPoisha: null,
      couponCode: null,
      validFrom: null,
      validUntil: null,
      tieBreakPriority: 10, // Wins ties over P3
    },
    {
      code: 'STAGE15',
      name: 'Coupon STAGE15 (15% off, cap 600 BDT, min 5,000 BDT)',
      scope: PromotionScope.BOOKING,
      percentageBps: 1500,
      applicableSectionCodes: [],
      minSeats: null,
      minSubtotalPoisha: 500000, // 5,000 BDT
      maxDiscountPoisha: 60000, // 600 BDT
      couponCode: 'STAGE15',
      validFrom: null,
      validUntil: new Date('2027-01-09T18:00:00.000Z'), // 2027-01-10 00:00:00 Asia/Dhaka
      tieBreakPriority: 20,
    },
  ];

  for (const p of promoDefs) {
    await prisma.promotion.upsert({
      where: { eventId_code: { eventId: event.id, code: p.code } },
      update: {},
      create: {
        eventId: event.id,
        ...p,
        active: true,
      },
    });
  }

  // 6. Sections, Rows & Seats (Appendix A — total 158 seats)
  const layoutDefs = [
    { code: 'VIP', name: 'VIP', pricePoisha: 350000, rows: ['A', 'B'], seatsPerRow: 10 },
    { code: 'GOLD', name: 'Gold', pricePoisha: 225000, rows: ['C', 'D', 'E', 'F'], seatsPerRow: 12 },
    {
      code: 'SILVER',
      name: 'Silver',
      pricePoisha: 127500,
      rows: ['G', 'H', 'J', 'K', 'L', 'M'], // No row I
      seatsPerRow: 15,
    },
  ];

  const seatMap = new Map<string, SeedSeatInput>();
  let globalRowOrder = 1;
  let globalSeatOrder = 1;

  for (let sIdx = 0; sIdx < layoutDefs.length; sIdx += 1) {
    const secDef = layoutDefs[sIdx];
    const section = await prisma.eventSection.upsert({
      where: { eventId_code: { eventId: event.id, code: secDef.code } },
      update: {},
      create: {
        eventId: event.id,
        code: secDef.code,
        name: secDef.name,
        pricePoisha: secDef.pricePoisha,
        displayOrder: sIdx + 1,
      },
    });

    for (const rowLabel of secDef.rows) {
      const row = await prisma.eventRow.upsert({
        where: { eventId_rowLabel: { eventId: event.id, rowLabel } },
        update: {},
        create: {
          eventId: event.id,
          sectionId: section.id,
          rowLabel,
          seatCount: secDef.seatsPerRow,
          displayOrder: globalRowOrder++,
        },
      });

      for (let seatNum = 1; seatNum <= secDef.seatsPerRow; seatNum += 1) {
        const seatCode = `${rowLabel}-${seatNum}`;
        const seat = await prisma.seat.upsert({
          where: { eventId_seatCode: { eventId: event.id, seatCode } },
          update: {},
          create: {
            eventId: event.id,
            sectionId: section.id,
            rowId: row.id,
            seatCode,
            seatNumber: seatNum,
            displayOrder: globalSeatOrder++,
          },
        });

        seatMap.set(seatCode, {
          seatId: seat.id,
          seatCode,
          rowLabel,
          seatNumber: seatNum,
          sectionId: section.id,
          sectionCode: section.code,
          rowId: row.id,
          pricePoisha: section.pricePoisha,
        });
      }
    }
  }

  // 7. Appendix B Seed Bookings (All Paid, UTC timestamps, idempotent via paymentRef)
  const seedBookings = [
    {
      ref: 'SEED-B1',
      at: new Date('2026-12-30T17:45:00.000Z'),
      seatCodes: ['A-1', 'A-2'],
      couponCode: null as string | null,
    },
    {
      ref: 'SEED-B2',
      at: new Date('2026-12-30T18:15:00.000Z'),
      seatCodes: ['C-1', 'C-2', 'C-3', 'C-4'],
      couponCode: 'STAGE15',
    },
    {
      ref: 'SEED-B3',
      at: new Date('2026-12-31T17:59:59.000Z'),
      seatCodes: ['G-1', 'G-2', 'G-3'],
      couponCode: 'STAGE15',
    },
    {
      ref: 'SEED-B4',
      at: new Date('2026-12-31T18:00:00.000Z'),
      seatCodes: ['G-4', 'G-5', 'G-6'],
      couponCode: 'STAGE15',
    },
    {
      ref: 'SEED-B5',
      at: new Date('2027-01-09T18:00:00.000Z'),
      seatCodes: ['D-5', 'D-6', 'D-7', 'H-8'],
      couponCode: 'STAGE15',
    },
    {
      ref: 'SEED-B6',
      at: new Date('2027-01-10T06:30:00.000Z'),
      seatCodes: seatRange('A', 3, 8),
      couponCode: null as string | null,
    },
  ];

  const pricingRules: SeedPricingRule[] = promoDefs.map((p) => ({
    code: p.code,
    scope: p.scope,
    percentageBps: p.percentageBps,
    applicableSectionCodes: p.applicableSectionCodes,
    minSeats: p.minSeats,
    minSubtotalPoisha: p.minSubtotalPoisha,
    maxDiscountPoisha: p.maxDiscountPoisha,
    couponCode: p.couponCode,
    validUntil: p.validUntil,
    tieBreakPriority: p.tieBreakPriority,
  }));

  for (const bDef of seedBookings) {
    const existingBooking = await prisma.booking.findUnique({
      where: { paymentRef: bDef.ref },
    });
    if (existingBooking) {
      continue;
    }

    const seats = bDef.seatCodes.map((code) => {
      const seat = seatMap.get(code);
      if (!seat) {
        throw new Error(`Missing seeded seat ${code}`);
      }
      return seat;
    });

    const priced = computeSeedBookingPricing(
      seats,
      pricingRules,
      pricingConfigData,
      bDef.couponCode,
      bDef.at,
    );

    const holdExpiresAt = new Date(bDef.at.getTime() + 480 * 1000);

    await prisma.$transaction(async (tx) => {
      const booking = await tx.booking.create({
        data: {
          eventId: event.id,
          customerId: customer.id,
          customerEmail: customer.email,
          paymentRef: bDef.ref,
          status: BookingStatus.PAID,
          couponCode: bDef.couponCode,
          pricedAt: bDef.at,
          holdExpiresAt,
          paidAt: bDef.at,
          seatCount: seats.length,
          grossPoisha: priced.grossPoisha,
          earlyBirdDiscountPoisha: priced.earlyBirdDiscountPoisha,
          subtotalPoisha: priced.subtotalPoisha,
          bookingDiscountCode: priced.bookingDiscountCode,
          bookingDiscountPoisha: priced.bookingDiscountPoisha,
          serviceFeePoisha: priced.serviceFeePoisha,
          vatPoisha: priced.vatPoisha,
          payablePoisha: priced.payablePoisha,
          payableBdt: priced.payableBdt,
          pricingSnapshot: priced as unknown as object,
          createdAt: bDef.at,
        },
      });

      for (const line of priced.seatLines) {
        const bs = await tx.bookingSeat.create({
          data: {
            bookingId: booking.id,
            eventId: event.id,
            sectionId: line.sectionId,
            rowId: line.rowId,
            seatId: line.seatId,
            seatCode: line.seatCode,
            status: BookingSeatStatus.PAID,
            unitGrossPoisha: line.unitGrossPoisha,
            earlyBirdDiscountPoisha: line.earlyBirdDiscountPoisha,
            postEarlyBirdPoisha: line.postEarlyBirdPoisha,
            bookingDiscountSharePoisha: line.bookingDiscountSharePoisha,
            netPricePoisha: line.netPricePoisha,
            createdAt: bDef.at,
          },
        });

        await tx.ticket.create({
          data: {
            bookingId: booking.id,
            bookingSeatId: bs.id,
            eventId: event.id,
            seatId: line.seatId,
            ticketCode: `TKT-${bDef.ref}-${line.seatCode}`,
            status: TicketStatus.ACTIVE,
            issuedAt: bDef.at,
          },
        });
      }
    });
  }

  // eslint-disable-next-line no-console
  console.log(
    `Seed complete: event="${event.title}", seats=${seatMap.size}, users=3, bookings=6 (idempotent).`,
  );
}

seed()
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
