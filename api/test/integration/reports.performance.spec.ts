import { NotFoundException } from '@nestjs/common';
import { PrismaClient, UserRole } from '@prisma/client';
import { randomUUID } from 'crypto';
import { SessionData } from '../../src/modules/auth';
import { ReportsService } from '../../src/modules/reports/reports.service';

const DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://ticketing:ticketing_dev_password@localhost:5433/ticketing?schema=public';

const LARGE_EVENT_SLUG = 'bangabandhu-stadium-perf-test';

describe('Organizer Reports Performance & Query Count (TC-22, 200k bookings)', () => {
  let prisma: PrismaClient;
  let reports: ReportsService;
  let organizer: SessionData;
  let otherOrganizer: SessionData;
  let largeEventId: string;
  let queryCount = 0;

  beforeAll(async () => {
    prisma = new PrismaClient({
      datasources: { db: { url: DB_URL } },
      log: [{ emit: 'event', level: 'query' }],
    });
    prisma.$on('query' as never, () => {
      queryCount += 1;
    });
    await prisma.$connect();

    reports = new ReportsService(prisma as never);

    const event = await prisma.event.findUnique({
      where: { slug: LARGE_EVENT_SLUG },
      include: { organizer: true },
    });

    if (!event) {
      throw new Error(
        `Large test event "${LARGE_EVENT_SLUG}" not found. Run "npm run db:seed:large" first.`,
      );
    }

    const totalBookings = await prisma.booking.count({ where: { eventId: event.id } });
    expect(totalBookings).toBeGreaterThanOrEqual(200_000);

    largeEventId = event.id;
    organizer = {
      userId: event.organizer.id,
      email: event.organizer.email,
      fullName: event.organizer.fullName,
      role: UserRole.ORGANIZER,
      createdAt: new Date().toISOString(),
    };
    otherOrganizer = {
      userId: randomUUID(),
      email: 'other-org@test.local',
      fullName: 'Other Organizer',
      role: UserRole.ORGANIZER,
      createdAt: new Date().toISOString(),
    };
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('Report 1: daily revenue in Asia/Dhaka runs < 300ms and includes zero-sales days', async () => {
    const t0 = performance.now();
    const res = await reports.getDailyRevenue(organizer, largeEventId, {
      startDate: '2026-12-01',
      endDate: '2027-01-14',
    });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(300);
    expect(res.days).toHaveLength(45);
    expect(res.totals.bookings).toBe(200_000);

    const zeroDay1 = res.days.find((d) => d.date === '2026-12-10');
    const zeroDay2 = res.days.find((d) => d.date === '2026-12-22');
    expect(zeroDay1).toMatchObject({ bookings: 0, revenueBdt: 0 });
    expect(zeroDay2).toMatchObject({ bookings: 0, revenueBdt: 0 });
  });

  it('Report 2: section occupancy & refunds runs < 300ms on 200k bookings', async () => {
    const t0 = performance.now();
    const res = await reports.getSectionOccupancy(organizer, largeEventId, {});
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(300);
    expect(res.sections).toHaveLength(3);
    expect(res.totals.totalSeats).toBe(250_000);
    expect(res.totals.refundsPaidCount).toBe(2_000);
    expect(res.totals.occupancyPercent).toBeGreaterThan(0);
  });

  it('Report 3: constant SQL query count for 10 vs 100 rows, fast cursor pagination & pg_trgm search (< 300ms)', async () => {
    // 10 rows
    queryCount = 0;
    const t10 = performance.now();
    const page10 = await reports.listEventBookings(organizer, largeEventId, { limit: 10 });
    const ms10 = performance.now() - t10;
    const queriesFor10 = queryCount;

    // 100 rows
    queryCount = 0;
    const t100 = performance.now();
    const page100 = await reports.listEventBookings(organizer, largeEventId, { limit: 100 });
    const ms100 = performance.now() - t100;
    const queriesFor100 = queryCount;

    expect(page10.bookings).toHaveLength(10);
    expect(page100.bookings).toHaveLength(100);
    expect(ms10).toBeLessThan(300);
    expect(ms100).toBeLessThan(300);
    expect(queriesFor10).toBe(queriesFor100);
    expect(queriesFor10).toBe(2); // 1 ownership lookup + 1 paginated query (zero N+1)

    // Keyset cursor next page
    expect(page10.pagination.hasNextPage).toBe(true);
    expect(page10.pagination.nextCursor).toBeTruthy();

    const tNext = performance.now();
    const nextPage = await reports.listEventBookings(organizer, largeEventId, {
      limit: 10,
      cursor: page10.pagination.nextCursor!,
    });
    const msNext = performance.now() - tNext;
    expect(msNext).toBeLessThan(300);
    expect(nextPage.bookings).toHaveLength(10);
    const page1Ids = new Set(page10.bookings.map((b) => b.id));
    expect(nextPage.bookings.every((b) => !page1Ids.has(b.id))).toBe(true);

    // Substring email search via pg_trgm GIN index
    const tSearch = performance.now();
    const searchRes = await reports.listEventBookings(organizer, largeEventId, {
      search: 'rahman.42',
      limit: 25,
    });
    const msSearch = performance.now() - tSearch;
    expect(msSearch).toBeLessThan(300);
    expect(searchRes.bookings.length).toBeGreaterThan(0);
    expect(
      searchRes.bookings.every((b) => b.customerEmail.toLowerCase().includes('rahman.42')),
    ).toBe(true);
  });

  it('rejects another organizer with 404 on all 3 report endpoints', async () => {
    await expect(
      reports.getDailyRevenue(otherOrganizer, largeEventId, {
        startDate: '2026-12-01',
        endDate: '2026-12-10',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    await expect(
      reports.getSectionOccupancy(otherOrganizer, largeEventId, {}),
    ).rejects.toBeInstanceOf(NotFoundException);

    await expect(
      reports.listEventBookings(otherOrganizer, largeEventId, { limit: 10 }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
