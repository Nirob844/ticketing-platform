'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/components/auth/AuthProvider';
import { ApiError, apiFetch, formatPoisha } from '@/lib/api';
import { BookingStatus, EventSummary } from '@/lib/types';

interface DailyRevenueResponse {
  event: { id: string; slug: string; title: string; timezone: string };
  range: { startDate: string; endDate: string };
  totals: { bookings: number; revenuePoisha: number; revenueBdt: number };
  days: Array<{
    date: string;
    bookings: number;
    revenuePoisha: number;
    revenueBdt: number;
  }>;
}

interface OccupancyResponse {
  event: { id: string; slug: string; title: string };
  refundRange: { startDate: string; endDate: string } | null;
  totals: {
    totalSeats: number;
    seatsSold: number;
    occupancyPercent: number;
    refundsPaidCount: number;
    refundsPaidPoisha: number;
  };
  sections: Array<{
    sectionId: string;
    code: string;
    name: string;
    pricePoisha: number;
    totalSeats: number;
    seatsSold: number;
    occupancyPercent: number;
    refundsPaidCount: number;
    refundsPaidPoisha: number;
  }>;
}

interface ReportBookingRow {
  id: string;
  paymentRef: string;
  customerEmail: string;
  status: BookingStatus;
  seatCount: number;
  payablePoisha: number;
  payableBdt: number;
  totalRefundedPoisha: number;
  failureReason: string | null;
  paidAt: string | null;
  createdAt: string;
}

interface BookingListReportResponse {
  event: { id: string; slug: string; title: string };
  pagination: {
    limit: number;
    hasNextPage: boolean;
    nextCursor: string | null;
  };
  bookings: ReportBookingRow[];
}

const BOOKING_STATUS_OPTIONS: Array<{ value: '' | BookingStatus; label: string }> = [
  { value: '', label: 'All statuses' },
  { value: 'PAID', label: 'Paid' },
  { value: 'PARTIALLY_REFUNDED', label: 'Partially refunded' },
  { value: 'CANCELLED', label: 'Cancelled' },
  { value: 'HELD', label: 'Held' },
  { value: 'EXPIRED', label: 'Expired' },
  { value: 'PAYMENT_FAILED', label: 'Payment failed' },
  { value: 'LATE_PAYMENT_REFUND_REQUIRED', label: 'Late payment refund required' },
  { value: 'AMOUNT_MISMATCH', label: 'Amount mismatch' },
];

function toDhakaDateString(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function addDays(dateStr: string, days: number): string {
  const base = new Date(`${dateStr}T00:00:00+06:00`);
  return toDhakaDateString(new Date(base.getTime() + days * 86_400_000));
}

function formatDateTimeDhaka(iso: string | null): string {
  if (!iso) return '-';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Dhaka',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function statusBadgeStyle(status: BookingStatus): { label: string; classes: string } {
  switch (status) {
    case 'PAID':
      return { label: 'Paid', classes: 'border-boxwood bg-emerald-50 text-boxwood' };
    case 'PARTIALLY_REFUNDED':
      return {
        label: 'Partially refunded',
        classes: 'border-stage-brass bg-amber-50 text-stage-brass',
      };
    case 'HELD':
      return { label: 'Held', classes: 'border-boxwood bg-hall text-boxwood' };
    case 'EXPIRED':
      return { label: 'Expired', classes: 'border-hairline bg-stock text-muted-ink' };
    case 'CANCELLED':
      return { label: 'Cancelled', classes: 'border-punch-rose bg-rose-50 text-punch-rose' };
    case 'PAYMENT_FAILED':
      return {
        label: 'Payment failed',
        classes: 'border-punch-rose bg-rose-50 text-punch-rose',
      };
    case 'LATE_PAYMENT_REFUND_REQUIRED':
      return {
        label: 'Late payment refund required',
        classes: 'border-punch-rose bg-rose-50 text-punch-rose',
      };
    case 'AMOUNT_MISMATCH':
      return {
        label: 'Amount mismatch',
        classes: 'border-punch-rose bg-rose-50 text-punch-rose',
      };
  }
}

export function OrganizerDashboardClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, loading: authLoading } = useAuth();

  const initialEventOverride = searchParams.get('event') ?? '';

  const [events, setEvents] = useState<EventSummary[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<string>(initialEventOverride);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState<string | null>(null);

  // Date range inputs & applied values (Asia/Dhaka)
  const [draftStartDate, setDraftStartDate] = useState('');
  const [draftEndDate, setDraftEndDate] = useState('');
  const [appliedRange, setAppliedRange] = useState<{ startDate: string; endDate: string } | null>(
    null,
  );
  const [rangeError, setRangeError] = useState<string | null>(null);

  // Report 1 & 2 state
  const [dailyRevenue, setDailyRevenue] = useState<DailyRevenueResponse | null>(null);
  const [occupancy, setOccupancy] = useState<OccupancyResponse | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [metricsError, setMetricsError] = useState<string | null>(null);

  // Alerts state
  const [mismatchAlerts, setMismatchAlerts] = useState<ReportBookingRow[]>([]);
  const [lateRefundAlerts, setLateRefundAlerts] = useState<ReportBookingRow[]>([]);
  const [alertsLoading, setAlertsLoading] = useState(false);

  // Report 3 state (keyset pagination)
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | BookingStatus>('');
  const [scopeBookingsByDate, setScopeBookingsByDate] = useState(false);
  const [pageLimit, setPageLimit] = useState(25);
  const [cursorStack, setCursorStack] = useState<Array<string | undefined>>([undefined]);
  const [bookingsReport, setBookingsReport] = useState<BookingListReportResponse | null>(null);
  const [bookingsLoading, setBookingsLoading] = useState(false);
  const [bookingsError, setBookingsError] = useState<string | null>(null);

  const currentCursor = cursorStack[cursorStack.length - 1];

  // Redirect unauthenticated users
  useEffect(() => {
    if (!authLoading && !user) {
      router.replace('/login?next=%2Forganizer');
    }
  }, [authLoading, user, router]);

  // Load event list & initialize default Asia/Dhaka date range
  const loadEvents = useCallback(async () => {
    setEventsLoading(true);
    setEventsError(null);
    try {
      const res = await apiFetch<{ serverTime: string; events: EventSummary[] }>('/events');
      setEvents(res.events);

      const serverToday = toDhakaDateString(new Date(res.serverTime));
      const fallbackStart = addDays(serverToday, -7);
      const pickedEvent =
        res.events.find((e) => e.id === initialEventOverride || e.slug === initialEventOverride) ??
        res.events[0];
      const eventStart = pickedEvent
        ? toDhakaDateString(new Date(pickedEvent.startsAt))
        : serverToday;
      const defaultEnd = eventStart > serverToday ? eventStart : serverToday;

      setSelectedEventId((prev) => prev || pickedEvent?.id || '');
      setDraftStartDate((prev) => prev || fallbackStart);
      setDraftEndDate((prev) => prev || defaultEnd);
      setAppliedRange((prev) => prev ?? { startDate: fallbackStart, endDate: defaultEnd });
    } catch (err) {
      setEventsError(
        err instanceof Error ? err.message : 'Could not load organizer events. Try again.',
      );
    } finally {
      setEventsLoading(false);
    }
  }, [initialEventOverride]);

  useEffect(() => {
    if (user && user.role === 'ORGANIZER') {
      void loadEvents();
    }
  }, [user, loadEvents]);

  // Load Report 1 & Report 2
  const loadMetrics = useCallback(async () => {
    if (!selectedEventId || !appliedRange) return;
    setMetricsLoading(true);
    setMetricsError(null);
    try {
      const qs = new URLSearchParams({
        startDate: appliedRange.startDate,
        endDate: appliedRange.endDate,
      }).toString();

      const [revRes, occRes] = await Promise.all([
        apiFetch<DailyRevenueResponse>(
          `/reports/events/${encodeURIComponent(selectedEventId)}/daily-revenue?${qs}`,
        ),
        apiFetch<OccupancyResponse>(
          `/reports/events/${encodeURIComponent(selectedEventId)}/occupancy?${qs}`,
        ),
      ]);
      setDailyRevenue(revRes);
      setOccupancy(occRes);
    } catch (err) {
      if (err instanceof ApiError && err.statusCode === 401) {
        router.replace('/login?next=%2Forganizer');
        return;
      }
      setMetricsError(
        err instanceof Error
          ? err.message
          : 'Could not load revenue and occupancy reports. Try again.',
      );
    } finally {
      setMetricsLoading(false);
    }
  }, [selectedEventId, appliedRange, router]);

  useEffect(() => {
    if (user?.role === 'ORGANIZER' && selectedEventId && appliedRange) {
      void loadMetrics();
    }
  }, [user, selectedEventId, appliedRange, loadMetrics]);

  // Load mismatch & late-payment refund alerts
  const loadAlerts = useCallback(async () => {
    if (!selectedEventId) return;
    setAlertsLoading(true);
    try {
      const [mismatchRes, lateRes] = await Promise.all([
        apiFetch<BookingListReportResponse>(
          `/reports/events/${encodeURIComponent(selectedEventId)}/bookings?status=AMOUNT_MISMATCH&limit=5`,
        ),
        apiFetch<BookingListReportResponse>(
          `/reports/events/${encodeURIComponent(selectedEventId)}/bookings?status=LATE_PAYMENT_REFUND_REQUIRED&limit=5`,
        ),
      ]);
      setMismatchAlerts(mismatchRes.bookings);
      setLateRefundAlerts(lateRes.bookings);
    } catch {
      setMismatchAlerts([]);
      setLateRefundAlerts([]);
    } finally {
      setAlertsLoading(false);
    }
  }, [selectedEventId]);

  useEffect(() => {
    if (user?.role === 'ORGANIZER' && selectedEventId) {
      void loadAlerts();
    }
  }, [user, selectedEventId, loadAlerts]);

  // Load Report 3 (keyset cursor booking list)
  const loadBookingsReport = useCallback(async () => {
    if (!selectedEventId) return;
    setBookingsLoading(true);
    setBookingsError(null);
    try {
      const params = new URLSearchParams();
      params.set('limit', String(pageLimit));
      if (appliedSearch.trim()) params.set('search', appliedSearch.trim());
      if (statusFilter) params.set('status', statusFilter);
      if (scopeBookingsByDate && appliedRange) {
        params.set('startDate', appliedRange.startDate);
        params.set('endDate', appliedRange.endDate);
      }
      if (currentCursor) params.set('cursor', currentCursor);

      const res = await apiFetch<BookingListReportResponse>(
        `/reports/events/${encodeURIComponent(selectedEventId)}/bookings?${params.toString()}`,
      );
      setBookingsReport(res);
    } catch (err) {
      if (err instanceof ApiError && err.statusCode === 401) {
        router.replace('/login?next=%2Forganizer');
        return;
      }
      setBookingsError(
        err instanceof Error ? err.message : 'Could not load booking list. Try again.',
      );
    } finally {
      setBookingsLoading(false);
    }
  }, [
    selectedEventId,
    pageLimit,
    appliedSearch,
    statusFilter,
    scopeBookingsByDate,
    appliedRange,
    currentCursor,
    router,
  ]);

  useEffect(() => {
    if (user?.role === 'ORGANIZER' && selectedEventId) {
      void loadBookingsReport();
    }
  }, [user, selectedEventId, loadBookingsReport]);

  const maxDailyRevenue = useMemo(
    () => Math.max(0, ...(dailyRevenue?.days.map((d) => d.revenuePoisha) ?? [0])),
    [dailyRevenue],
  );

  const zeroSalesDaysCount = useMemo(
    () => (dailyRevenue?.days ?? []).filter((d) => d.bookings === 0).length,
    [dailyRevenue],
  );

  const handleApplyRange = (e: FormEvent) => {
    e.preventDefault();
    if (!draftStartDate || !draftEndDate) {
      setRangeError('Choose both a start date and an end date.');
      return;
    }
    if (draftEndDate < draftStartDate) {
      setRangeError('End date must be on or after the start date.');
      return;
    }
    setRangeError(null);
    setAppliedRange({ startDate: draftStartDate, endDate: draftEndDate });
    if (scopeBookingsByDate) {
      setCursorStack([undefined]);
    }
  };

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    setCursorStack([undefined]);
    setAppliedSearch(searchInput.trim());
  };

  const handleRefreshAll = () => {
    void loadMetrics();
    void loadAlerts();
    void loadBookingsReport();
  };

  if (authLoading || (!user && !authLoading)) {
    return (
      <main className="space-y-6" aria-label="Loading organizer dashboard">
        <div className="h-9 w-64 animate-pulse rounded bg-hairline/60" />
        <div className="h-24 animate-pulse rounded-md border border-hairline bg-hall" />
      </main>
    );
  }

  if (user && user.role !== 'ORGANIZER') {
    return (
      <main className="mx-auto max-w-lg py-10">
        <div
          role="alert"
          className="rounded-md border border-punch-rose bg-rose-50 p-6 text-punch-rose"
        >
          <h1 className="font-display text-xl font-bold">Organizer access required</h1>
          <p className="mt-2 text-sm">
            Reports and booking management are restricted to organizer accounts.
          </p>
          <Link
            href="/"
            className="mt-4 inline-block rounded border border-hairline bg-hall px-4 py-2 text-sm font-medium text-ink hover:bg-stock"
          >
            Browse events
          </Link>
        </div>
      </main>
    );
  }

  const totalAlertCount = mismatchAlerts.length + lateRefundAlerts.length;

  return (
    <main className="space-y-6 pb-12">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-[-0.02em] text-ink">
            Organizer dashboard
          </h1>
          <p className="mt-1 text-sm text-muted-ink">
            Daily revenue in Asia/Dhaka time, section occupancy, refunds, and searchable booking ledger.
          </p>
        </div>
        <button
          type="button"
          onClick={handleRefreshAll}
          disabled={!selectedEventId || metricsLoading}
          className="w-fit rounded border border-hairline bg-hall px-4 py-2 text-sm font-medium text-ink hover:border-boxwood disabled:opacity-50"
        >
          Refresh reports
        </button>
      </header>

      {/* Event selector + Asia/Dhaka date range bar */}
      <section
        aria-label="Report filters"
        className="rounded-md border border-hairline bg-hall p-4 sm:p-5"
      >
        {eventsError ? (
          <div role="alert" className="text-sm text-punch-rose">
            {eventsError}
          </div>
        ) : eventsLoading ? (
          <div className="h-12 animate-pulse rounded bg-stock" />
        ) : events.length === 0 && !initialEventOverride ? (
          <p className="text-sm text-muted-ink">
            No published events found. Publish an event to inspect revenue, occupancy, and bookings.
          </p>
        ) : (
          <form
            onSubmit={handleApplyRange}
            className="grid grid-cols-1 gap-4 md:grid-cols-[1fr_160px_160px_auto] md:items-end"
          >
            <div>
              <label
                htmlFor="organizer-event"
                className="mb-1 block text-xs font-medium text-muted-ink"
              >
                Event
              </label>
              <select
                id="organizer-event"
                value={selectedEventId}
                onChange={(e) => {
                  setSelectedEventId(e.target.value);
                  setCursorStack([undefined]);
                }}
                className="w-full rounded border border-hairline bg-stock px-3 py-2 text-sm text-ink"
              >
                {initialEventOverride &&
                  !events.some(
                    (ev) =>
                      ev.id === initialEventOverride || ev.slug === initialEventOverride,
                  ) && (
                    <option value={initialEventOverride}>
                      {initialEventOverride}
                    </option>
                  )}
                {events.map((ev) => (
                  <option key={ev.id} value={ev.id}>
                    {ev.title} ({ev.venue.city})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="range-start"
                className="mb-1 block text-xs font-medium text-muted-ink"
              >
                Start date (Dhaka)
              </label>
              <input
                id="range-start"
                type="date"
                value={draftStartDate}
                onChange={(e) => setDraftStartDate(e.target.value)}
                className="w-full rounded border border-hairline bg-stock px-3 py-2 text-sm text-ink tabular-nums"
              />
            </div>

            <div>
              <label
                htmlFor="range-end"
                className="mb-1 block text-xs font-medium text-muted-ink"
              >
                End date (Dhaka)
              </label>
              <input
                id="range-end"
                type="date"
                value={draftEndDate}
                onChange={(e) => setDraftEndDate(e.target.value)}
                className="w-full rounded border border-hairline bg-stock px-3 py-2 text-sm text-ink tabular-nums"
              />
            </div>

            <button
              type="submit"
              className="rounded bg-boxwood px-4 py-2 text-sm font-semibold text-hall hover:bg-boxwood-dark"
            >
              Apply range
            </button>
          </form>
        )}

        {rangeError && (
          <p role="alert" className="mt-2 text-xs font-medium text-punch-rose">
            {rangeError}
          </p>
        )}
      </section>

      {/* Exception alerts: AMOUNT_MISMATCH & LATE_PAYMENT_REFUND_REQUIRED */}
      {!alertsLoading && totalAlertCount > 0 && (
        <section
          role="alert"
          aria-label="Payment review alerts"
          className="space-y-3 rounded-md border border-punch-rose bg-rose-50 p-5 text-punch-rose"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-lg font-bold">
              Action needed: {totalAlertCount} flagged booking
              {totalAlertCount === 1 ? '' : 's'}
            </h2>
            <div className="flex flex-wrap gap-2">
              {mismatchAlerts.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('AMOUNT_MISMATCH');
                    setCursorStack([undefined]);
                  }}
                  className="rounded border border-punch-rose bg-hall px-3 py-1 text-xs font-semibold text-punch-rose hover:bg-rose-100"
                >
                  Filter amount mismatch ({mismatchAlerts.length})
                </button>
              )}
              {lateRefundAlerts.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('LATE_PAYMENT_REFUND_REQUIRED');
                    setCursorStack([undefined]);
                  }}
                  className="rounded border border-punch-rose bg-hall px-3 py-1 text-xs font-semibold text-punch-rose hover:bg-rose-100"
                >
                  Filter late refunds ({lateRefundAlerts.length})
                </button>
              )}
            </div>
          </div>

          <ul className="space-y-1.5 text-sm">
            {[...mismatchAlerts, ...lateRefundAlerts].map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 border-t border-punch-rose/20 pt-1.5 first:border-t-0 first:pt-0"
              >
                <span className="tabular-nums">
                  <span className="font-semibold">{item.paymentRef}</span> ({item.status.replaceAll('_', ' ').toLowerCase()}) for {item.customerEmail}, {formatPoisha(item.payablePoisha)}
                </span>
                <Link
                  href={`/bookings/${item.id}`}
                  className="text-xs font-semibold underline"
                >
                  Inspect booking
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!alertsLoading && selectedEventId && totalAlertCount === 0 && (
        <div className="rounded-md border border-hairline bg-hall px-4 py-2.5 text-xs text-muted-ink">
          No amount mismatches or late-payment refund alerts on this event.
        </div>
      )}

      {metricsError && (
        <div
          role="alert"
          className="rounded-md border border-punch-rose bg-rose-50 px-4 py-3 text-sm text-punch-rose"
        >
          {metricsError}
        </div>
      )}

      {/* Report 1 & Report 2 summary cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-md border border-hairline bg-hall p-4">
          <span className="block text-xs text-muted-ink">Revenue in range</span>
          <span className="mt-1 block font-display text-2xl font-bold text-ink tabular-nums">
            {dailyRevenue ? formatPoisha(dailyRevenue.totals.revenuePoisha) : '-'}
          </span>
        </div>
        <div className="rounded-md border border-hairline bg-hall p-4">
          <span className="block text-xs text-muted-ink">Paid bookings in range</span>
          <span className="mt-1 block font-display text-2xl font-bold text-ink tabular-nums">
            {dailyRevenue ? dailyRevenue.totals.bookings.toLocaleString('en-US') : '-'}
          </span>
        </div>
        <div className="rounded-md border border-hairline bg-hall p-4">
          <span className="block text-xs text-muted-ink">Overall occupancy</span>
          <span className="mt-1 block font-display text-2xl font-bold text-ink tabular-nums">
            {occupancy ? `${occupancy.totals.occupancyPercent}%` : '-'}
          </span>
          {occupancy && (
            <span className="mt-0.5 block text-xs text-muted-ink tabular-nums">
              {occupancy.totals.seatsSold.toLocaleString('en-US')} /{' '}
              {occupancy.totals.totalSeats.toLocaleString('en-US')} seats
            </span>
          )}
        </div>
        <div className="rounded-md border border-hairline bg-hall p-4">
          <span className="block text-xs text-muted-ink">Refunds paid in range</span>
          <span className="mt-1 block font-display text-2xl font-bold text-stage-brass tabular-nums">
            {occupancy ? formatPoisha(occupancy.totals.refundsPaidPoisha) : '-'}
          </span>
          {occupancy && (
            <span className="mt-0.5 block text-xs text-muted-ink tabular-nums">
              {occupancy.totals.refundsPaidCount.toLocaleString('en-US')} cancelled seat
              {occupancy.totals.refundsPaidCount === 1 ? '' : 's'}
            </span>
          )}
        </div>
      </div>

      {/* Report 1: Daily revenue table & proportional bar visualization */}
      <section
        aria-label="Daily revenue report"
        className="rounded-md border border-hairline bg-hall"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline px-5 py-3.5">
          <div>
            <h2 className="font-display text-lg font-bold text-ink">
              Daily revenue (Asia/Dhaka)
            </h2>
            {dailyRevenue && (
              <p className="text-xs text-muted-ink tabular-nums">
                {dailyRevenue.range.startDate} to {dailyRevenue.range.endDate} ({dailyRevenue.days.length} days, {zeroSalesDaysCount} zero-sales)
              </p>
            )}
          </div>
        </div>

        {metricsLoading && !dailyRevenue ? (
          <div className="p-5">
            <div className="h-44 animate-pulse rounded bg-stock" />
          </div>
        ) : !dailyRevenue || dailyRevenue.days.length === 0 ? (
          <p className="p-6 text-sm text-muted-ink">
            No days returned for this range.
          </p>
        ) : (
          <div className="max-h-96 overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 border-b border-hairline bg-stock text-xs font-medium text-muted-ink">
                <tr>
                  <th className="px-5 py-2.5">Date (Dhaka)</th>
                  <th className="px-3 py-2.5 text-right">Bookings</th>
                  <th className="w-1/2 px-3 py-2.5">Trend</th>
                  <th className="px-5 py-2.5 text-right">Revenue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {dailyRevenue.days.map((day) => {
                  const pct =
                    maxDailyRevenue > 0
                      ? Math.round((day.revenuePoisha / maxDailyRevenue) * 100)
                      : 0;
                  const isZero = day.bookings === 0;
                  return (
                    <tr
                      key={day.date}
                      className={isZero ? 'text-muted-ink' : 'text-ink'}
                    >
                      <td className="whitespace-nowrap px-5 py-2 font-medium tabular-nums">
                        {day.date}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                        {day.bookings.toLocaleString('en-US')}
                      </td>
                      <td className="px-3 py-2">
                        <div className="h-3 w-full overflow-hidden rounded-sm bg-stock">
                          <div
                            className={`h-full ${isZero ? 'bg-hairline' : 'bg-boxwood'}`}
                            style={{ width: isZero ? '0%' : `${Math.max(pct, 2)}%` }}
                          />
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-5 py-2 text-right font-medium tabular-nums">
                        {formatPoisha(day.revenuePoisha)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Report 2: Section occupancy & refunds */}
      <section
        aria-label="Section occupancy and refunds"
        className="rounded-md border border-hairline bg-hall"
      >
        <div className="border-b border-hairline px-5 py-3.5">
          <h2 className="font-display text-lg font-bold text-ink">
            Section occupancy and refunds
          </h2>
        </div>

        {metricsLoading && !occupancy ? (
          <div className="p-5">
            <div className="h-36 animate-pulse rounded bg-stock" />
          </div>
        ) : !occupancy || occupancy.sections.length === 0 ? (
          <p className="p-6 text-sm text-muted-ink">No section data available.</p>
        ) : (
          <div className="divide-y divide-hairline">
            {occupancy.sections.map((sec) => (
              <div
                key={sec.sectionId}
                className="grid grid-cols-1 gap-3 px-5 py-4 md:grid-cols-[180px_1fr_180px] md:items-center"
              >
                <div>
                  <p className="font-display text-base font-bold text-ink">{sec.name}</p>
                  <p className="text-xs text-muted-ink tabular-nums">
                    {formatPoisha(sec.pricePoisha)} per seat
                  </p>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs tabular-nums">
                    <span className="font-medium text-ink">
                      {sec.seatsSold.toLocaleString('en-US')} /{' '}
                      {sec.totalSeats.toLocaleString('en-US')} sold
                    </span>
                    <span className="font-semibold text-boxwood">
                      {sec.occupancyPercent}%
                    </span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label={`${sec.name} occupancy`}
                    aria-valuenow={sec.occupancyPercent}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="h-3 w-full overflow-hidden rounded-sm border border-hairline bg-stock"
                  >
                    <div
                      className="h-full bg-boxwood"
                      style={{ width: `${Math.min(100, sec.occupancyPercent)}%` }}
                    />
                  </div>
                </div>

                <div className="md:text-right">
                  <span className="block text-sm font-semibold text-stage-brass tabular-nums">
                    {formatPoisha(sec.refundsPaidPoisha)}
                  </span>
                  <span className="block text-xs text-muted-ink tabular-nums">
                    {sec.refundsPaidCount.toLocaleString('en-US')} refund
                    {sec.refundsPaidCount === 1 ? '' : 's'} paid
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Report 3: Searchable/filterable keyset booking list */}
      <section
        aria-label="Booking list"
        className="rounded-md border border-hairline bg-hall"
      >
        <div className="space-y-4 border-b border-hairline px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-lg font-bold text-ink">Bookings</h2>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-ink">
              <input
                type="checkbox"
                checked={scopeBookingsByDate}
                onChange={(e) => {
                  setScopeBookingsByDate(e.target.checked);
                  setCursorStack([undefined]);
                }}
                className="h-4 w-4 accent-boxwood"
              />
              Filter by selected date range
            </label>
          </div>

          <form
            onSubmit={handleSearchSubmit}
            className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_210px_110px_auto_auto]"
          >
            <input
              type="search"
              aria-label="Search customer email"
              maxLength={100}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search customer email (e.g. customer)"
              className="w-full rounded border border-hairline bg-stock px-3 py-2 text-sm text-ink"
            />

            <select
              aria-label="Filter by booking status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as '' | BookingStatus);
                setCursorStack([undefined]);
              }}
              className="w-full rounded border border-hairline bg-stock px-3 py-2 text-sm text-ink"
            >
              {BOOKING_STATUS_OPTIONS.map((opt) => (
                <option key={opt.label} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <select
              aria-label="Rows per page"
              value={pageLimit}
              onChange={(e) => {
                setPageLimit(Number(e.target.value));
                setCursorStack([undefined]);
              }}
              className="w-full rounded border border-hairline bg-stock px-3 py-2 text-sm text-ink tabular-nums"
            >
              <option value={10}>10 rows</option>
              <option value={25}>25 rows</option>
              <option value={50}>50 rows</option>
              <option value={100}>100 rows</option>
            </select>

            <button
              type="submit"
              className="rounded bg-boxwood px-4 py-2 text-sm font-semibold text-hall hover:bg-boxwood-dark"
            >
              Search
            </button>

            <button
              type="button"
              onClick={() => {
                setSearchInput('');
                setAppliedSearch('');
                setStatusFilter('');
                setScopeBookingsByDate(false);
                setCursorStack([undefined]);
              }}
              className="rounded border border-hairline bg-hall px-3 py-2 text-sm font-medium text-ink hover:bg-stock"
            >
              Clear
            </button>
          </form>
        </div>

        {bookingsError && (
          <div role="alert" className="p-5 text-sm text-punch-rose">
            {bookingsError}
          </div>
        )}

        {bookingsLoading && !bookingsReport ? (
          <div className="space-y-2 p-5">
            <div className="h-10 animate-pulse rounded bg-stock" />
            <div className="h-10 animate-pulse rounded bg-stock" />
            <div className="h-10 animate-pulse rounded bg-stock" />
          </div>
        ) : !bookingsReport || bookingsReport.bookings.length === 0 ? (
          <p className="p-6 text-sm text-muted-ink">
            No bookings matched your current filters.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-hairline bg-stock text-xs font-medium text-muted-ink">
                <tr>
                  <th className="px-5 py-2.5">Ref</th>
                  <th className="px-3 py-2.5">Customer email</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5 text-right">Seats</th>
                  <th className="px-3 py-2.5 text-right">Payable</th>
                  <th className="px-3 py-2.5 text-right">Refunded</th>
                  <th className="px-3 py-2.5">Created (Dhaka)</th>
                  <th className="px-5 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {bookingsReport.bookings.map((row) => {
                  const badge = statusBadgeStyle(row.status);
                  return (
                    <tr key={row.id} className="text-ink hover:bg-stock/50">
                      <td className="whitespace-nowrap px-5 py-3 font-medium tabular-nums">
                        {row.paymentRef}
                      </td>
                      <td className="px-3 py-3 text-muted-ink">{row.customerEmail}</td>
                      <td className="whitespace-nowrap px-3 py-3">
                        <span
                          className={`inline-flex items-center rounded border px-2 py-0.5 text-xs font-semibold ${badge.classes}`}
                        >
                          {badge.label}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">
                        {row.seatCount}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-right font-medium tabular-nums">
                        {formatPoisha(row.payablePoisha)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums text-stage-brass">
                        {row.totalRefundedPoisha > 0
                          ? formatPoisha(row.totalRefundedPoisha)
                          : '-'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-xs text-muted-ink tabular-nums">
                        {formatDateTimeDhaka(row.createdAt)}
                      </td>
                      <td className="whitespace-nowrap px-5 py-3 text-right">
                        <Link
                          href={`/bookings/${row.id}`}
                          className="text-xs font-semibold text-boxwood hover:underline"
                        >
                          View
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Keyset pagination footer */}
        {bookingsReport && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline px-5 py-3 text-xs text-muted-ink">
            <span className="tabular-nums">
              Page {cursorStack.length} ({bookingsReport.bookings.length} shown)
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={cursorStack.length <= 1 || bookingsLoading}
                onClick={() =>
                  setCursorStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev))
                }
                className="rounded border border-hairline bg-hall px-3 py-1.5 font-medium text-ink hover:border-boxwood disabled:cursor-not-allowed disabled:opacity-50"
              >
                Previous page
              </button>
              <button
                type="button"
                disabled={!bookingsReport.pagination.hasNextPage || bookingsLoading}
                onClick={() => {
                  const next = bookingsReport.pagination.nextCursor;
                  if (next) {
                    setCursorStack((prev) => [...prev, next]);
                  }
                }}
                className="rounded border border-hairline bg-hall px-3 py-1.5 font-medium text-ink hover:border-boxwood disabled:cursor-not-allowed disabled:opacity-50"
              >
                Next page
              </button>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
