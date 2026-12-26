import { EventStatus, PrismaClient, UserRole } from '@prisma/client';
import { hashPassword } from '../modules/auth/utils/password.util';

const prisma = new PrismaClient();

const LARGE_EVENT_SLUG = 'bangabandhu-stadium-perf-test';
const TARGET_BOOKINGS = 200_000;
const CHUNK_SIZE = 50_000;

/**
 * Standalone performance-test dataset generator (Part F, TC-22).
 * Creates a separate 250,000-seat stadium event and inserts 200,000 paid bookings
 * via PostgreSQL generate_series without violating the active-seat partial unique index.
 *
 * Intentionally NOT executed during default `docker compose up` seeding.
 * Run manually via: npm run db:seed:large (or `cd api && npm run seed:large`).
 */
async function seedLargeEvent(): Promise<void> {
  const startMs = Date.now();

  // 1. Reuse existing seeded organizer (or create fallback if DB wasn't seeded yet)
  let organizer = await prisma.user.findFirst({ where: { role: UserRole.ORGANIZER } });
  if (!organizer) {
    organizer = await prisma.user.create({
      data: {
        email: 'organizer@ticketing.local',
        fullName: 'Dhaka Events Organizer',
        passwordHash: hashPassword('Organizer123!'),
        role: UserRole.ORGANIZER,
      },
    });
  }

  let customer = await prisma.user.findFirst({ where: { role: UserRole.CUSTOMER } });
  if (!customer) {
    customer = await prisma.user.create({
      data: {
        email: 'customer@ticketing.local',
        fullName: 'Demo Customer',
        passwordHash: hashPassword('Customer123!'),
        role: UserRole.CUSTOMER,
      },
    });
  }

  // 2. Venue & separate large test event (isTestEvent = true hides it from normal GET /events)
  let venue = await prisma.venue.findFirst({
    where: { name: 'Bangabandhu National Stadium (Perf Test)', city: 'Dhaka' },
  });
  if (!venue) {
    venue = await prisma.venue.create({
      data: {
        name: 'Bangabandhu National Stadium (Perf Test)',
        city: 'Dhaka',
        timezone: 'Asia/Dhaka',
      },
    });
  }

  const event = await prisma.event.upsert({
    where: { slug: LARGE_EVENT_SLUG },
    update: {},
    create: {
      venueId: venue.id,
      organizerId: organizer.id,
      slug: LARGE_EVENT_SLUG,
      title: 'Stadium Mega Concert (200k Perf Test)',
      description: 'Dedicated high-volume event for organizer report benchmarking (TC-22).',
      startsAt: new Date('2027-01-20T13:00:00.000Z'),
      timezone: 'Asia/Dhaka',
      maxSeatsPerBooking: 6,
      holdDurationSeconds: 480,
      status: EventStatus.PUBLISHED,
      isTestEvent: true,
    },
  });

  await prisma.eventPricingConfig.upsert({
    where: { eventId: event.id },
    update: {},
    create: {
      eventId: event.id,
      currency: 'BDT',
      subunitsPerUnit: 100,
      serviceFeeBps: 250,
      serviceFeeMinPoisha: 4000,
      serviceFeeMaxPoisha: 15000,
      vatBps: 500,
      payableRoundingUnitPoisha: 100,
      refundTiersJson: [
        { minHoursBefore: 72, rateBps: 9000 },
        { minHoursBefore: 24, rateBps: 5000 },
        { minHoursBefore: 0, rateBps: 0 },
      ],
    },
  });

  // Idempotency guard
  const existingBookings = await prisma.booking.count({ where: { eventId: event.id } });
  if (existingBookings >= TARGET_BOOKINGS) {
    // eslint-disable-next-line no-console
    console.log(
      `Large test event "${LARGE_EVENT_SLUG}" already has ${existingBookings} bookings. Skipping.`,
    );
    return;
  }

  // 3. Create 3 sections, 250 rows x 1,000 seats = 250,000 seats via bulk SQL
  const sectionSpecs = [
    { code: 'VIP', name: 'VIP', pricePoisha: 350000, payableBdt: 3767, rowStart: 1, rowCount: 50, order: 1 },
    { code: 'GOLD', name: 'Gold', pricePoisha: 225000, payableBdt: 2422, rowStart: 51, rowCount: 80, order: 2 },
    { code: 'SILVER', name: 'Silver', pricePoisha: 127500, payableBdt: 1381, rowStart: 131, rowCount: 120, order: 3 },
  ];

  const existingSeats = await prisma.seat.count({ where: { eventId: event.id } });
  if (existingSeats === 0) {
    // eslint-disable-next-line no-console
    console.log('Generating 250,000 stadium seats...');
    for (const sec of sectionSpecs) {
      const section = await prisma.eventSection.upsert({
        where: { eventId_code: { eventId: event.id, code: sec.code } },
        update: {},
        create: {
          eventId: event.id,
          code: sec.code,
          name: sec.name,
          pricePoisha: sec.pricePoisha,
          displayOrder: sec.order,
        },
      });

      const rowEnd = sec.rowStart + sec.rowCount - 1;
      await prisma.$executeRaw`
        INSERT INTO event_rows (id, event_id, section_id, row_label, seat_count, display_order)
        SELECT
          md5(${event.id} || ':row:' || r)::uuid,
          ${event.id}::uuid,
          ${section.id}::uuid,
          'R' || lpad(r::text, 3, '0'),
          1000,
          r
        FROM generate_series(${sec.rowStart}::int, ${rowEnd}::int) AS r
        ON CONFLICT (event_id, row_label) DO NOTHING
      `;

      await prisma.$executeRaw`
        INSERT INTO seats (id, event_id, section_id, row_id, seat_code, seat_number, display_order)
        SELECT
          md5(${event.id} || ':seat:' || r || ':' || s)::uuid,
          ${event.id}::uuid,
          ${section.id}::uuid,
          md5(${event.id} || ':row:' || r)::uuid,
          'R' || lpad(r::text, 3, '0') || '-' || s,
          s,
          ((r - 1) * 1000) + s
        FROM generate_series(${sec.rowStart}::int, ${rowEnd}::int) AS r
        CROSS JOIN generate_series(1, 1000) AS s
        ON CONFLICT (event_id, seat_code) DO NOTHING
      `;
    }
    // eslint-disable-next-line no-console
    console.log(`250,000 seats created in ${((Date.now() - startMs) / 1000).toFixed(1)}s.`);
  }

  // 4. Bulk insert 200,000 bookings + 200,000 booking_seats in chunks of 50,000.
  //    Dates span 2026-12-01..2027-01-14 (Asia/Dhaka) with 2 intentional zero-sales days:
  //    2026-12-10 and 2026-12-22 (offset days 9 and 21).
  // eslint-disable-next-line no-console
  console.log(`Generating ${TARGET_BOOKINGS.toLocaleString()} paid bookings in chunks of ${CHUNK_SIZE.toLocaleString()}...`);

  for (let offset = existingBookings; offset < TARGET_BOOKINGS; offset += CHUNK_SIZE) {
    const startIdx = offset + 1;
    const endIdx = Math.min(offset + CHUNK_SIZE, TARGET_BOOKINGS);

    // Insert bookings first so foreign key references in booking_seats always see committed rows
    await prisma.$executeRaw`
      WITH gen AS (
        SELECT
          g,
          ((g - 1) / 1000) + 1 AS row_num,
          CASE
            WHEN ((g - 1) / 1000) + 1 <= 50 THEN 350000
            WHEN ((g - 1) / 1000) + 1 <= 130 THEN 225000
            ELSE 127500
          END AS gross_p,
          CASE
            WHEN ((g - 1) / 1000) + 1 <= 50 THEN 3767
            WHEN ((g - 1) / 1000) + 1 <= 130 THEN 2422
            ELSE 1381
          END AS pay_bdt,
          -- Skip day offsets 9 (2026-12-10) & 21 (2026-12-22) to create real zero-sales days
          CASE
            WHEN (g % 45) = 9 THEN 10
            WHEN (g % 45) = 21 THEN 22
            ELSE (g % 45)
          END AS day_offset,
          -- ~97% PAID, ~2% PARTIALLY_REFUNDED (paid_at set), ~1% CANCELLED (refunded)
          CASE
            WHEN (g % 100) = 0 THEN 'CANCELLED'
            WHEN (g % 50) = 1 THEN 'PARTIALLY_REFUNDED'
            ELSE 'PAID'
          END AS b_status
        FROM generate_series(${startIdx}::int, ${endIdx}::int) AS g
      ),
      enriched AS (
        SELECT
          gen.*,
          md5(${event.id} || ':booking:' || gen.g)::uuid AS booking_id,
          (TIMESTAMP WITH TIME ZONE '2026-12-01 00:00:00+06:00'
            + make_interval(days => gen.day_offset, secs => (gen.g * 37) % 86400)) AS ts_paid,
          CASE (gen.g % 5)
            WHEN 0 THEN 'rahman.' || (gen.g % 50000) || '@dhaka.net'
            WHEN 1 THEN 'tanvir_' || (gen.g % 50000) || '@ticket.bd'
            WHEN 2 THEN 'nusrat.' || (gen.g % 50000) || '@example.com'
            WHEN 3 THEN 'karim-' || (gen.g % 50000) || '@mail.local'
            ELSE 'fan' || gen.g || '@concert.bd'
          END AS email
        FROM gen
      )
      INSERT INTO bookings (
        id, event_id, customer_id, customer_email, payment_ref, status,
        priced_at, hold_expires_at, paid_at, cancelled_at,
        seat_count, gross_poisha, early_bird_discount_poisha, subtotal_poisha,
        booking_discount_poisha, service_fee_poisha, vat_poisha,
        payable_poisha, payable_bdt, total_refunded_poisha,
        created_at, updated_at
      )
      SELECT
        e.booking_id,
        ${event.id}::uuid,
        ${customer.id}::uuid,
        e.email,
        'LARGE-' || lpad(e.g::text, 7, '0'),
        e.b_status::"BookingStatus",
        e.ts_paid,
        e.ts_paid + interval '8 minutes',
        e.ts_paid,
        CASE WHEN e.b_status = 'CANCELLED' THEN e.ts_paid + interval '2 days' ELSE NULL END,
        1,
        e.gross_p,
        0,
        e.gross_p,
        0,
        8750,
        17938,
        e.pay_bdt * 100,
        e.pay_bdt,
        CASE
          WHEN e.b_status IN ('CANCELLED', 'PARTIALLY_REFUNDED') THEN (e.gross_p * 9) / 10
          ELSE 0
        END,
        e.ts_paid,
        e.ts_paid
      FROM enriched e
      ON CONFLICT (payment_ref) DO NOTHING
    `;

    await prisma.$executeRaw`
      WITH gen AS (
        SELECT
          g,
          ((g - 1) / 1000) + 1 AS row_num,
          ((g - 1) % 1000) + 1 AS seat_num,
          CASE
            WHEN ((g - 1) / 1000) + 1 <= 50 THEN 'VIP'
            WHEN ((g - 1) / 1000) + 1 <= 130 THEN 'GOLD'
            ELSE 'SILVER'
          END AS sec_code,
          CASE
            WHEN ((g - 1) / 1000) + 1 <= 50 THEN 350000
            WHEN ((g - 1) / 1000) + 1 <= 130 THEN 225000
            ELSE 127500
          END AS gross_p,
          CASE
            WHEN (g % 45) = 9 THEN 10
            WHEN (g % 45) = 21 THEN 22
            ELSE (g % 45)
          END AS day_offset,
          CASE
            WHEN (g % 100) = 0 THEN 'CANCELLED'
            ELSE 'PAID'
          END AS bs_status
        FROM generate_series(${startIdx}::int, ${endIdx}::int) AS g
      ),
      enriched AS (
        SELECT
          gen.*,
          md5(${event.id} || ':booking:' || gen.g)::uuid AS booking_id,
          (TIMESTAMP WITH TIME ZONE '2026-12-01 00:00:00+06:00'
            + make_interval(days => gen.day_offset, secs => (gen.g * 37) % 86400)) AS ts_paid
        FROM gen
      )
      INSERT INTO booking_seats (
        id, booking_id, event_id, section_id, row_id, seat_id, seat_code,
        status, unit_gross_poisha, early_bird_discount_poisha, post_early_bird_poisha,
        booking_discount_share_poisha, net_price_poisha,
        refund_poisha, refund_rate_bps, cancelled_at, released_at, created_at
      )
      SELECT
        md5(${event.id} || ':bseat:' || e.g)::uuid,
        e.booking_id,
        ${event.id}::uuid,
        sec.id,
        md5(${event.id} || ':row:' || e.row_num)::uuid,
        md5(${event.id} || ':seat:' || e.row_num || ':' || e.seat_num)::uuid,
        'R' || lpad(e.row_num::text, 3, '0') || '-' || e.seat_num,
        e.bs_status::"BookingSeatStatus",
        e.gross_p,
        0,
        e.gross_p,
        0,
        e.gross_p,
        CASE WHEN e.bs_status = 'CANCELLED' THEN (e.gross_p * 9) / 10 ELSE 0 END,
        CASE WHEN e.bs_status = 'CANCELLED' THEN 9000 ELSE NULL END,
        CASE WHEN e.bs_status = 'CANCELLED' THEN e.ts_paid + interval '2 days' ELSE NULL END,
        CASE WHEN e.bs_status = 'CANCELLED' THEN e.ts_paid + interval '2 days' ELSE NULL END,
        e.ts_paid
      FROM enriched e
      INNER JOIN event_sections sec
        ON sec.event_id = ${event.id}::uuid AND sec.code = e.sec_code
      ON CONFLICT DO NOTHING
    `;

    // eslint-disable-next-line no-console
    console.log(`  Inserted bookings ${startIdx.toLocaleString()}..${endIdx.toLocaleString()}`);
  }

  // 5. Refresh planner stats so EXPLAIN ANALYZE reflects real 200k distribution immediately
  await prisma.$executeRawUnsafe('ANALYZE bookings');
  await prisma.$executeRawUnsafe('ANALYZE booking_seats');
  await prisma.$executeRawUnsafe('ANALYZE seats');

  const finalBookings = await prisma.booking.count({ where: { eventId: event.id } });
  const finalSeats = await prisma.seat.count({ where: { eventId: event.id } });
  const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(1);

  // eslint-disable-next-line no-console
  console.log(
    `Done! eventId=${event.id} slug="${LARGE_EVENT_SLUG}" seats=${finalSeats} bookings=${finalBookings} in ${elapsedSec}s.`,
  );
}

seedLargeEvent()
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error('Large seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
