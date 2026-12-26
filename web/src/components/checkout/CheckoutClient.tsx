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
      dateStyle: 'long',
      timeStyle: 'medium',
      timeZone: timezone,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function statusDescription(status: BookingStatus): {
  title: string;
  body: string;
  tone: 'boxwood' | 'brass' | 'rose';
} {
  switch (status) {
    case 'PAID':
      return {
        title: 'Payment confirmed',
        body: 'This booking is already paid and confirmed. Open your booking to view your tickets.',
        tone: 'boxwood',
      };
    case 'PARTIALLY_REFUNDED':
      return {
        title: 'Partially refunded',
        body: 'One or more seats on this booking were cancelled and refunded.',
        tone: 'brass',
      };
    case 'CANCELLED':
      return {
        title: 'Booking cancelled',
        body: 'All seats on this booking have been cancelled and released back to the seat map.',
        tone: 'rose',
      };
    case 'PAYMENT_FAILED':
      return {
        title: 'Payment failed',
        body: 'The payment attempt did not succeed. Return to the seat map to check seat availability and start a new hold.',
        tone: 'rose',
      };
    case 'LATE_PAYMENT_REFUND_REQUIRED':
      return {
        title: 'Late payment needs manual refund',
        body: 'Payment arrived after your hold expired and the seats were no longer available. A refund has been flagged.',
        tone: 'rose',
      };
    case 'AMOUNT_MISMATCH':
      return {
        title: 'Payment amount mismatch',
        body: 'The payment amount received did not match the booking total. Check your booking details for status.',
        tone: 'rose',
      };
    default:
      return {
        title: 'Hold expired',
        body: 'Your hold window ended and these seats have been released back to the seat map.',
        tone: 'rose',
      };
  }
}

export function CheckoutClient({ bookingId }: { bookingId: string }) {
  const router = useRouter();
  const [booking, setBooking] = useState<BookingDetail | null>(null);
  const [serverTime, setServerTime] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);

  const loadBooking = useCallback(async () => {
    setError(null);
    setNotFound(false);
    try {
      const res = await apiFetch<{ serverTime: string; booking: BookingDetail }>(
        `/bookings/${bookingId}`,
      );
      setServerTime(res.serverTime);
      setBooking(res.booking);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.statusCode === 401) {
          router.replace(`/login?next=${encodeURIComponent(`/checkout/${bookingId}`)}`);
          return;
        }
        if (err.statusCode === 404) {
          setNotFound(true);
          setError('Booking not found or you do not have access to it.');
          return;
        }
        setError(err.message);
      } else {
        setError('Could not load checkout details. Check your connection and try again.');
      }
    } finally {
      setLoading(false);
    }
  }, [bookingId, router]);

  useEffect(() => {
    setLoading(true);
    void loadBooking();
  }, [loadBooking]);

  const targetExpiry =
    booking && booking.status === 'HELD' ? booking.holdExpiresAt : null;

  const { countdown } = useServerClock(serverTime, targetExpiry);

  const isHeld = booking?.status === 'HELD';
  const isExpired =
    booking?.status === 'EXPIRED' || (isHeld && Boolean(countdown?.isExpired));
  const isActiveHold = Boolean(booking && isHeld && !isExpired);
  const isWarning = Boolean(
    isActiveHold && countdown && countdown.remainingSeconds <= 120,
  );

  if (loading) {
    return (
      <main className="mx-auto max-w-4xl space-y-6" aria-label="Loading checkout">
        <div className="space-y-2">
          <div className="h-8 w-56 animate-pulse rounded bg-hairline/60" />
          <div className="h-4 w-72 animate-pulse rounded bg-hairline/40" />
        </div>
        <div className="h-24 animate-pulse rounded-md border border-hairline bg-hall" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_340px]">
          <div className="h-64 animate-pulse rounded-md border border-hairline bg-hall" />
          <div className="h-72 animate-pulse rounded-md border border-hairline bg-hall" />
        </div>
      </main>
    );
  }

  if (error || !booking) {
    return (
      <main className="mx-auto max-w-lg py-10">
        <div
          role="alert"
          className="rounded-md border border-punch-rose bg-rose-50 p-6 text-punch-rose"
        >
          <h1 className="font-display text-xl font-bold">
            {notFound ? 'Booking unavailable' : 'Could not load checkout'}
          </h1>
          <p className="mt-2 text-sm">{error ?? 'Booking could not be found.'}</p>
          <div className="mt-5 flex flex-wrap gap-3">
            {!notFound && (
              <button
                type="button"
                onClick={() => {
                  setLoading(true);
                  void loadBooking();
                }}
                className="rounded bg-punch-rose px-4 py-2 text-sm font-medium text-hall hover:opacity-90"
              >
                Try again
              </button>
            )}
            <Link
              href="/"
              className="rounded border border-hairline bg-hall px-4 py-2 text-sm font-medium text-ink hover:bg-stock"
            >
              Browse events
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const afterDiscountPoisha = booking.subtotalPoisha - booking.bookingDiscountPoisha;
  const preRoundPoisha =
    afterDiscountPoisha + booking.serviceFeePoisha + booking.vatPoisha;
  const roundingPoisha = booking.payablePoisha - preRoundPoisha;
  const nonHeldBanner = !isHeld ? statusDescription(booking.status) : null;

  return (
    <main className="mx-auto max-w-4xl space-y-6 pb-10">
      <header className="space-y-1">
        <Link
          href={`/events/${booking.event.slug}`}
          className="inline-block text-sm font-medium text-boxwood hover:underline"
        >
          Back to seat map
        </Link>
        <h1 className="font-display text-3xl font-bold tracking-[-0.02em] text-ink">
          Review your hold
        </h1>
        <p className="text-sm text-muted-ink">
          {booking.event.title}
          {booking.event.venue ? `, ${booking.event.venue.name}` : ''}
        </p>
        <p className="text-sm font-medium text-ink tabular-nums">
          {formatDateTime(booking.event.startsAt, booking.event.timezone)} ({booking.event.timezone})
        </p>
      </header>

      {/* Server-driven countdown banner for active holds */}
      {isActiveHold && countdown && (
        <section
          aria-live="polite"
          aria-label="Hold timer"
          className={`flex flex-col gap-3 rounded-md border px-5 py-4 sm:flex-row sm:items-center sm:justify-between ${
            isWarning
              ? 'border-stage-brass bg-amber-50 text-stage-brass'
              : 'border-boxwood bg-emerald-50 text-boxwood'
          }`}
        >
          <div className="space-y-0.5">
            <p className="text-sm font-semibold">
              {isWarning
                ? 'Less than 2 minutes left to pay'
                : 'Your seats are held for you'}
            </p>
            <p className="text-xs opacity-90">
              {isWarning
                ? 'Complete payment before the timer reaches zero or these seats will be released.'
                : 'Timer is synced with the server clock and stays accurate after page refresh.'}
            </p>
          </div>
          <div className="shrink-0 sm:text-right">
            <span className="block text-xs opacity-90">Time remaining</span>
            <span className="font-display text-3xl font-bold tracking-[-0.02em] tabular-nums">
              {countdown.formatted}
            </span>
          </div>
        </section>
      )}

      {/* Expired banner */}
      {isExpired && (
        <section
          role="alert"
          className="space-y-3 rounded-md border border-punch-rose bg-rose-50 px-5 py-4 text-punch-rose"
        >
          <div>
            <h2 className="font-display text-lg font-bold">Hold expired</h2>
            <p className="mt-1 text-sm">
              Your hold window ended and these seats have been released back to the seat map. Select available seats again to create a new hold.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link
              href={`/events/${booking.event.slug}`}
              className="rounded bg-punch-rose px-4 py-2 text-sm font-semibold text-hall hover:opacity-90"
            >
              Back to seat map
            </Link>
            <Link
              href={`/bookings/${booking.id}`}
              className="rounded border border-punch-rose bg-hall px-4 py-2 text-sm font-medium text-punch-rose hover:bg-rose-100"
            >
              View booking
            </Link>
          </div>
        </section>
      )}

      {/* Other non-HELD statuses (PAID, CANCELLED, PAYMENT_FAILED, etc.) */}
      {!isHeld && !isExpired && nonHeldBanner && (
        <section
          role="status"
          className={`space-y-3 rounded-md border px-5 py-4 ${
            nonHeldBanner.tone === 'boxwood'
              ? 'border-boxwood bg-emerald-50 text-boxwood'
              : nonHeldBanner.tone === 'brass'
                ? 'border-stage-brass bg-amber-50 text-stage-brass'
                : 'border-punch-rose bg-rose-50 text-punch-rose'
          }`}
        >
          <div>
            <h2 className="font-display text-lg font-bold">{nonHeldBanner.title}</h2>
            <p className="mt-1 text-sm">{nonHeldBanner.body}</p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link
              href={`/bookings/${booking.id}`}
              className="rounded bg-boxwood px-4 py-2 text-sm font-semibold text-hall hover:bg-boxwood-dark"
            >
              View booking
            </Link>
            <Link
              href={`/events/${booking.event.slug}`}
              className="rounded border border-hairline bg-hall px-4 py-2 text-sm font-medium text-ink hover:bg-stock"
            >
              Back to seat map
            </Link>
          </div>
        </section>
      )}

      {/* Main layout: left seat breakdown, right ticket-stub pricing ledger */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_340px] lg:items-start">
        <section
          aria-label="Held seats"
          className="rounded-md border border-hairline bg-hall"
        >
          <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
            <h2 className="font-display text-lg font-bold text-ink">
              Seats ({booking.seatCount})
            </h2>
            <span className="text-xs text-muted-ink tabular-nums">
              Ref {booking.paymentRef}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-hairline bg-stock text-xs font-medium text-muted-ink">
                <tr>
                  <th className="px-5 py-2.5">Seat</th>
                  <th className="px-3 py-2.5">Section</th>
                  <th className="px-3 py-2.5 text-right">Base</th>
                  <th className="px-3 py-2.5 text-right">Discounts</th>
                  <th className="px-5 py-2.5 text-right">Net</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {booking.seats.map((seat) => {
                  const seatDiscount =
                    (seat.earlyBirdDiscountPoisha ?? 0) +
                    (seat.bookingDiscountSharePoisha ?? 0);
                  const basePrice =
                    seat.unitGrossPoisha ?? seat.netPricePoisha + seatDiscount;

                  return (
                    <tr key={seat.id} className="text-ink">
                      <td className="whitespace-nowrap px-5 py-3 font-semibold tabular-nums">
                        {seat.seatCode}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-muted-ink">
                        {seat.sectionName ?? seat.sectionCode ?? '-'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">
                        {formatPoisha(basePrice)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums text-boxwood">
                        {seatDiscount > 0 ? `-${formatPoisha(seatDiscount)}` : '-'}
                      </td>
                      <td className="whitespace-nowrap px-5 py-3 text-right font-medium tabular-nums">
                        {formatPoisha(seat.netPricePoisha)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="border-t border-hairline px-5 py-3 text-xs text-muted-ink tabular-nums">
            Hold expires at{' '}
            {formatDateTime(booking.holdExpiresAt, booking.event.timezone)} ({booking.event.timezone})
          </div>
        </section>

        {/* Perforated ticket-stub ledger */}
        <aside
          aria-label="Price breakdown"
          className="rounded-md border border-hairline bg-hall"
        >
          <div className="space-y-3 p-5">
            <h2 className="font-display text-lg font-bold text-ink">
              Price breakdown
            </h2>

            <dl className="space-y-2.5 text-sm">
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted-ink">
                  Seats total ({booking.seatCount})
                </dt>
                <dd className="tabular-nums text-ink">
                  {formatPoisha(booking.grossPoisha)}
                </dd>
              </div>

              {booking.earlyBirdDiscountPoisha > 0 && (
                <>
                  <div className="flex items-baseline justify-between gap-2 text-boxwood">
                    <dt>Early-bird discount</dt>
                    <dd className="tabular-nums">
                      -{formatPoisha(booking.earlyBirdDiscountPoisha)}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-2 border-t border-hairline pt-2">
                    <dt className="text-muted-ink">Subtotal</dt>
                    <dd className="tabular-nums text-ink">
                      {formatPoisha(booking.subtotalPoisha)}
                    </dd>
                  </div>
                </>
              )}

              {booking.bookingDiscountPoisha > 0 && (
                <div className="flex items-baseline justify-between gap-2 text-boxwood">
                  <dt>
                    Discount
                    {booking.bookingDiscountCode
                      ? ` (${booking.bookingDiscountCode})`
                      : ''}
                  </dt>
                  <dd className="tabular-nums">
                    -{formatPoisha(booking.bookingDiscountPoisha)}
                  </dd>
                </div>
              )}

              {booking.couponCode && booking.bookingDiscountPoisha === 0 && (
                <div className="flex items-baseline justify-between gap-2 text-xs text-muted-ink">
                  <dt>Coupon {booking.couponCode}</dt>
                  <dd>Not applied</dd>
                </div>
              )}

              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted-ink">Service fee</dt>
                <dd className="tabular-nums text-ink">
                  {formatPoisha(booking.serviceFeePoisha)}
                </dd>
              </div>

              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted-ink">VAT</dt>
                <dd className="tabular-nums text-ink">
                  {formatPoisha(booking.vatPoisha)}
                </dd>
              </div>

              {roundingPoisha !== 0 && (
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-muted-ink">Rounding</dt>
                  <dd className="tabular-nums text-ink">
                    {roundingPoisha > 0 ? '+' : '-'}
                    {formatPoisha(Math.abs(roundingPoisha))}
                  </dd>
                </div>
              )}
            </dl>
          </div>

          <div className="ticket-perforated-top space-y-4 p-5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-sm font-medium text-ink">Total payable</span>
              <span className="font-display text-2xl font-bold text-ink tabular-nums">
                {formatPoisha(booking.payablePoisha)}
              </span>
            </div>

            {isActiveHold ? (
              <Link
                href={`/gateway/${booking.paymentRef}`}
                className="block w-full rounded bg-boxwood px-4 py-2.5 text-center text-sm font-semibold text-hall transition-colors hover:bg-boxwood-dark"
              >
                Continue to payment
              </Link>
            ) : isExpired ? (
              <Link
                href={`/events/${booking.event.slug}`}
                className="block w-full rounded bg-punch-rose px-4 py-2.5 text-center text-sm font-semibold text-hall hover:opacity-90"
              >
                Back to seat map
              </Link>
            ) : (
              <Link
                href={`/bookings/${booking.id}`}
                className="block w-full rounded bg-boxwood px-4 py-2.5 text-center text-sm font-semibold text-hall hover:bg-boxwood-dark"
              >
                View booking
              </Link>
            )}

            <p className="text-xs leading-relaxed text-muted-ink">
              Service fee and VAT are non-refundable if seats are cancelled later.
              Refund percentage follows the event schedule from the server clock.
            </p>
          </div>
        </aside>
      </div>
    </main>
  );
}
