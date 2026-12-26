'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useServerClock } from '@/hooks/useServerClock';
import { ApiError, apiFetch, formatPoisha } from '@/lib/api';
import { BookingDetail, BookingStatus } from '@/lib/types';

function formatDateTime(iso: string, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: timezone,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function statusStyle(status: BookingStatus): { label: string; classes: string } {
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

export function BookingsListClient() {
  const router = useRouter();
  const [bookings, setBookings] = useState<BookingDetail[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { syncServerTime } = useServerClock();

  const loadBookings = useCallback(async () => {
    setError(null);
    try {
      const res = await apiFetch<{ serverTime: string; bookings: BookingDetail[] }>(
        '/bookings',
      );
      setBookings(res.bookings);
      syncServerTime(res.serverTime);
    } catch (err) {
      if (err instanceof ApiError && err.statusCode === 401) {
        router.replace('/login?next=%2Fbookings');
        return;
      }
      setError(
        err instanceof Error
          ? err.message
          : 'Could not load your bookings. Check your connection and try again.',
      );
    } finally {
      setLoading(false);
    }
  }, [router, syncServerTime]);

  useEffect(() => {
    setLoading(true);
    void loadBookings();
  }, [loadBookings]);

  return (
    <main className="space-y-6 pb-10">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-[-0.02em] text-ink">
            My bookings
          </h1>
          <p className="mt-1 text-sm text-muted-ink">
            View tickets, check hold status, or cancel paid seats according to the event refund schedule.
          </p>
        </div>
        <Link
          href="/"
          className="w-fit rounded border border-hairline bg-hall px-4 py-2 text-sm font-medium text-ink hover:border-boxwood"
        >
          Browse events
        </Link>
      </header>

      {loading && (
        <div className="space-y-4" aria-label="Loading bookings">
          <div className="h-32 animate-pulse rounded-md border border-hairline bg-hall" />
          <div className="h-32 animate-pulse rounded-md border border-hairline bg-hall" />
          <div className="h-32 animate-pulse rounded-md border border-hairline bg-hall" />
        </div>
      )}

      {!loading && error && (
        <div
          role="alert"
          className="rounded-md border border-punch-rose bg-rose-50 p-5 text-sm text-punch-rose"
        >
          <p className="font-medium">{error}</p>
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              void loadBookings();
            }}
            className="mt-3 rounded border border-punch-rose bg-hall px-3.5 py-1.5 font-medium text-punch-rose hover:bg-rose-100"
          >
            Try again
          </button>
        </div>
      )}

      {!loading && !error && bookings.length === 0 && (
        <section className="rounded-md border border-hairline bg-hall p-8">
          <h2 className="font-display text-xl font-bold text-ink">No bookings yet</h2>
          <p className="mt-1.5 max-w-[55ch] text-sm text-muted-ink">
            Select seats from any live event to create a temporary hold and receive your tickets after payment.
          </p>
          <Link
            href="/"
            className="mt-4 inline-block rounded bg-boxwood px-4 py-2.5 text-sm font-semibold text-hall hover:bg-boxwood-dark"
          >
            Browse events
          </Link>
        </section>
      )}

      {!loading && !error && bookings.length > 0 && (
        <div className="space-y-4">
          {bookings.map((booking) => {
            const badge = statusStyle(booking.status);
            const activeTickets = booking.tickets.filter((t) => t.status === 'ACTIVE').length;
            const voidTickets = booking.tickets.filter((t) => t.status === 'VOID').length;

            return (
              <article
                key={booking.id}
                className="rounded-md border border-hairline bg-hall p-5"
              >
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h2 className="font-display text-xl font-bold text-ink">
                        {booking.event.title}
                      </h2>
                      <span
                        className={`inline-flex items-center rounded border px-2 py-0.5 text-xs font-semibold ${badge.classes}`}
                      >
                        {badge.label}
                      </span>
                    </div>

                    <p className="text-sm text-muted-ink tabular-nums">
                      {formatDateTime(booking.event.startsAt, booking.event.timezone)} ({booking.event.timezone})
                    </p>

                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-ink tabular-nums">
                      <span>Ref {booking.paymentRef}</span>
                      <span>
                        Seats: {booking.seats.map((s) => s.seatCode).join(', ')}
                      </span>
                      {booking.tickets.length > 0 && (
                        <span>
                          Tickets: {activeTickets} active
                          {voidTickets > 0 ? `, ${voidTickets} void` : ''}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-row items-end justify-between gap-4 border-t border-hairline pt-3 sm:flex-col sm:border-l sm:border-t-0 sm:pl-5 sm:pt-0">
                    <div className="sm:text-right">
                      <span className="block text-xs text-muted-ink">Payable</span>
                      <span className="font-display text-xl font-bold text-ink tabular-nums">
                        {formatPoisha(booking.payablePoisha)}
                      </span>
                      {booking.totalRefundedPoisha > 0 && (
                        <span className="block text-xs font-medium text-stage-brass tabular-nums">
                          Refunded {formatPoisha(booking.totalRefundedPoisha)}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {booking.status === 'HELD' && (
                        <Link
                          href={`/checkout/${booking.id}`}
                          className="rounded bg-boxwood px-3.5 py-2 text-xs font-semibold text-hall hover:bg-boxwood-dark"
                        >
                          Complete checkout
                        </Link>
                      )}
                      <Link
                        href={`/bookings/${booking.id}`}
                        className="rounded border border-hairline bg-stock px-3.5 py-2 text-xs font-medium text-ink hover:border-boxwood"
                      >
                        View booking
                      </Link>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </main>
  );
}
