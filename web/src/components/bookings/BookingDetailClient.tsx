'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/components/auth/AuthProvider';
import { useServerClock } from '@/hooks/useServerClock';
import { ApiError, apiFetch, formatPoisha } from '@/lib/api';
import { BookingDetail, BookingStatus, RefundTier } from '@/lib/types';

const MS_PER_HOUR = 3_600_000;
const BPS_DENOMINATOR = 10_000;

function mulDivHalfUp(value: number, numerator: number, denominator: number): number {
  const product = value * numerator;
  const quotient = Math.floor(product / denominator);
  const remainder = product % denominator;
  return remainder * 2 >= denominator ? quotient + 1 : quotient;
}

function resolveActiveTier(
  eventStartsAtIso: string,
  serverNowMs: number,
  refundTiers: RefundTier[],
): { hoursBeforeEvent: number; rateBps: number } {
  const diffMs = new Date(eventStartsAtIso).getTime() - serverNowMs;
  const hoursBeforeEvent = diffMs / MS_PER_HOUR;
  const sorted = [...refundTiers].sort((a, b) => b.minHoursBefore - a.minHoursBefore);

  for (const tier of sorted) {
    if (diffMs >= tier.minHoursBefore * MS_PER_HOUR) {
      return { hoursBeforeEvent, rateBps: tier.rateBps };
    }
  }
  return { hoursBeforeEvent, rateBps: 0 };
}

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

function formatPercentFromBps(bps: number): string {
  const pct = bps / 100;
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(2)}%`;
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

interface CancelResponse {
  bookingId: string;
  status: BookingStatus;
  cancelledAt: string;
  refundPoisha: number;
  totalRefundedPoisha: number;
  remainingPaidSeats: number;
  refundedSeats: Array<{
    seatCode: string;
    netPricePoisha: number;
    refundRateBps: number;
    refundPoisha: number;
  }>;
}

export function BookingDetailClient({ bookingId }: { bookingId: string }) {
  const router = useRouter();
  const { user } = useAuth();

  const [booking, setBooking] = useState<BookingDetail | null>(null);
  const [serverTime, setServerTime] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);

  const [selectedSeatCodes, setSelectedSeatCodes] = useState<string[]>([]);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancelSuccess, setCancelSuccess] = useState<CancelResponse | null>(null);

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
          router.replace(`/login?next=${encodeURIComponent(`/bookings/${bookingId}`)}`);
          return;
        }
        if (err.statusCode === 404) {
          setNotFound(true);
          setError('Booking not found or you do not have access to it.');
          return;
        }
        setError(err.message);
      } else {
        setError('Could not load booking details. Check your connection and try again.');
      }
    } finally {
      setLoading(false);
    }
  }, [bookingId, router]);

  useEffect(() => {
    setLoading(true);
    void loadBooking();
  }, [loadBooking]);

  const targetExpiry = booking?.status === 'HELD' ? booking.holdExpiresAt : null;
  const { countdown, getServerNowMs } = useServerClock(serverTime, targetExpiry);

  const paidSeats = useMemo(
    () => (booking?.seats ?? []).filter((s) => s.status === 'PAID'),
    [booking],
  );

  const canCancel = Boolean(
    user?.role === 'CUSTOMER' &&
      booking &&
      (booking.status === 'PAID' || booking.status === 'PARTIALLY_REFUNDED') &&
      paidSeats.length > 0,
  );

  const ticketBySeatId = useMemo(() => {
    const map = new Map<string, BookingDetail['tickets'][number]>();
    for (const t of booking?.tickets ?? []) {
      map.set(t.seatId, t);
    }
    return map;
  }, [booking]);

  const refundPreview = useMemo(() => {
    if (!booking || !serverTime) return null;
    const tiers = booking.event.refundTiers ?? [];
    const nowMs = getServerNowMs();
    const active = resolveActiveTier(booking.event.startsAt, nowMs, tiers);
    const perSeat = selectedSeatCodes.map((code) => {
      const seat = booking.seats.find((s) => s.seatCode === code);
      const net = seat?.netPricePoisha ?? 0;
      return {
        seatCode: code,
        netPricePoisha: net,
        refundPoisha: mulDivHalfUp(net, active.rateBps, BPS_DENOMINATOR),
      };
    });
    const totalRefundPoisha = perSeat.reduce((sum, item) => sum + item.refundPoisha, 0);
    return {
      ...active,
      tiers: [...tiers].sort((a, b) => b.minHoursBefore - a.minHoursBefore),
      perSeat,
      totalRefundPoisha,
    };
  }, [booking, serverTime, selectedSeatCodes, getServerNowMs]);

  const toggleSeat = (seatCode: string) => {
    setConfirmingCancel(false);
    setCancelError(null);
    setSelectedSeatCodes((prev) =>
      prev.includes(seatCode)
        ? prev.filter((c) => c !== seatCode)
        : [...prev, seatCode],
    );
  };

  const selectAllPaidSeats = () => {
    setConfirmingCancel(false);
    setCancelError(null);
    setSelectedSeatCodes(paidSeats.map((s) => s.seatCode));
  };

  const handleConfirmCancel = async () => {
    if (!booking || selectedSeatCodes.length === 0) return;
    setCancelling(true);
    setCancelError(null);
    setCancelSuccess(null);

    try {
      const res = await apiFetch<CancelResponse>(`/bookings/${booking.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({
          seatCodes: selectedSeatCodes,
        }),
      });
      setCancelSuccess(res);
      setSelectedSeatCodes([]);
      setConfirmingCancel(false);
      await loadBooking();
    } catch (err) {
      setConfirmingCancel(false);
      setCancelError(
        err instanceof Error
          ? err.message
          : 'Could not cancel selected seats. Refresh the page and try again.',
      );
      await loadBooking();
    } finally {
      setCancelling(false);
    }
  };

  if (loading) {
    return (
      <main className="mx-auto max-w-4xl space-y-6" aria-label="Loading booking">
        <div className="space-y-2">
          <div className="h-8 w-64 animate-pulse rounded bg-hairline/60" />
          <div className="h-4 w-80 animate-pulse rounded bg-hairline/40" />
        </div>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_320px]">
          <div className="h-80 animate-pulse rounded-md border border-hairline bg-hall" />
          <div className="h-64 animate-pulse rounded-md border border-hairline bg-hall" />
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
            {notFound ? 'Booking unavailable' : 'Could not load booking'}
          </h1>
          <p className="mt-2 text-sm">{error ?? 'Booking not found.'}</p>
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
              href="/bookings"
              className="rounded border border-hairline bg-hall px-4 py-2 text-sm font-medium text-ink hover:bg-stock"
            >
              My bookings
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const badge = statusStyle(booking.status);
  const backHref = user?.role === 'ORGANIZER' ? '/organizer' : '/bookings';
  const backLabel = user?.role === 'ORGANIZER' ? 'Back to organizer dashboard' : 'Back to my bookings';

  return (
    <main className="mx-auto max-w-4xl space-y-6 pb-12">
      <header className="space-y-2">
        <Link
          href={backHref}
          className="inline-block text-sm font-medium text-boxwood hover:underline"
        >
          {backLabel}
        </Link>

        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-display text-3xl font-bold tracking-[-0.02em] text-ink">
            {booking.event.title}
          </h1>
          <span
            className={`inline-flex items-center rounded border px-2.5 py-1 text-xs font-semibold ${badge.classes}`}
          >
            {badge.label}
          </span>
        </div>

        <p className="text-sm text-muted-ink">
          {booking.event.venue
            ? `${booking.event.venue.name}, ${booking.event.venue.city}`
            : null}
        </p>
        <p className="text-sm font-medium text-ink tabular-nums">
          {formatDateTime(booking.event.startsAt, booking.event.timezone)} ({booking.event.timezone})
        </p>

        <p className="text-xs text-muted-ink tabular-nums">
          Payment ref: <span className="font-semibold text-ink">{booking.paymentRef}</span>
        </p>
      </header>

      {/* Active hold shortcut or expired state */}
      {booking.status === 'HELD' && !countdown?.isExpired && (
        <section className="flex flex-col gap-3 rounded-md border border-boxwood bg-emerald-50 px-5 py-4 text-boxwood sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-semibold">Payment pending</p>
            <p className="text-xs opacity-90 tabular-nums">
              {countdown
                ? `Hold expires in ${countdown.formatted}. Complete payment before your seats are released.`
                : 'Finish checkout to confirm your seats.'}
            </p>
          </div>
          <Link
            href={`/checkout/${booking.id}`}
            className="w-fit rounded bg-boxwood px-4 py-2 text-sm font-semibold text-hall hover:bg-boxwood-dark"
          >
            Complete checkout
          </Link>
        </section>
      )}

      {(booking.status === 'EXPIRED' || (booking.status === 'HELD' && Boolean(countdown?.isExpired))) && (
        <section
          role="alert"
          className="flex flex-col gap-3 rounded-md border border-punch-rose bg-rose-50 px-5 py-4 text-punch-rose sm:flex-row sm:items-center sm:justify-between"
        >
          <div>
            <p className="text-sm font-semibold">Hold expired</p>
            <p className="text-xs">
              This hold expired and the seats were released back to the seat map.
            </p>
          </div>
          <Link
            href={`/events/${booking.event.slug}`}
            className="w-fit rounded bg-punch-rose px-4 py-2 text-sm font-semibold text-hall hover:opacity-90"
          >
            Back to seat map
          </Link>
        </section>
      )}

      {/* Special alert banners */}
      {booking.status === 'LATE_PAYMENT_REFUND_REQUIRED' && (
        <div
          role="alert"
          className="rounded-md border border-punch-rose bg-rose-50 px-5 py-4 text-sm text-punch-rose"
        >
          <p className="font-semibold">Late payment needs manual refund</p>
          <p className="mt-1">
            Payment arrived after the hold expired and at least one seat was no longer available. Your payment has been flagged for organizer refund.
          </p>
        </div>
      )}

      {booking.status === 'AMOUNT_MISMATCH' && (
        <div
          role="alert"
          className="rounded-md border border-punch-rose bg-rose-50 px-5 py-4 text-sm text-punch-rose"
        >
          <p className="font-semibold">Payment amount mismatch</p>
          <p className="mt-1">
            The payment amount received did not match the booking total ({formatPoisha(booking.payablePoisha)}). This booking is flagged for review.
          </p>
        </div>
      )}

      {cancelSuccess && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-md border border-boxwood bg-emerald-50 px-5 py-4 text-sm text-boxwood"
        >
          <p className="font-semibold">
            Cancelled {cancelSuccess.refundedSeats.map((s) => s.seatCode).join(', ')}
          </p>
          <p className="mt-1 tabular-nums">
            Refund recorded: {formatPoisha(cancelSuccess.refundPoisha)}. Corresponding tickets are now marked void and the seats are available again.
          </p>
        </div>
      )}

      {cancelError && (
        <div
          role="alert"
          className="rounded-md border border-punch-rose bg-rose-50 px-5 py-4 text-sm font-medium text-punch-rose"
        >
          {cancelError}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_320px] lg:items-start">
        <div className="space-y-6">
          {/* Seats & ticket audit table */}
          <section
            aria-label="Seats and tickets"
            className="rounded-md border border-hairline bg-hall"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline px-5 py-3.5">
              <h2 className="font-display text-lg font-bold text-ink">
                Seats and tickets ({booking.seatCount})
              </h2>
              {canCancel && (
                <button
                  type="button"
                  onClick={selectAllPaidSeats}
                  className="text-xs font-semibold text-boxwood hover:underline"
                >
                  Select all paid seats ({paidSeats.length})
                </button>
              )}
            </div>

            <ul className="divide-y divide-hairline">
              {booking.seats.map((seat) => {
                const ticket = ticketBySeatId.get(seat.seatId);
                const isPaid = seat.status === 'PAID';
                const checked = selectedSeatCodes.includes(seat.seatCode);

                return (
                  <li key={seat.id} className="px-5 py-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex items-start gap-3">
                        {canCancel && (
                          <input
                            id={`cancel-seat-${seat.seatCode}`}
                            type="checkbox"
                            disabled={!isPaid}
                            checked={checked}
                            onChange={() => toggleSeat(seat.seatCode)}
                            aria-label={`Select seat ${seat.seatCode} to cancel`}
                            className="mt-1 h-5 w-5 shrink-0 cursor-pointer accent-punch-rose disabled:cursor-not-allowed disabled:opacity-40"
                          />
                        )}

                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <label
                              htmlFor={canCancel && isPaid ? `cancel-seat-${seat.seatCode}` : undefined}
                              className={`font-display text-base font-bold text-ink tabular-nums ${
                                canCancel && isPaid ? 'cursor-pointer' : ''
                              }`}
                            >
                              {seat.seatCode}
                            </label>
                            {seat.sectionName && (
                              <span className="text-xs text-muted-ink">{seat.sectionName}</span>
                            )}
                            <span
                              className={`rounded border px-2 py-0.5 text-xs font-medium ${
                                seat.status === 'PAID'
                                  ? 'border-boxwood bg-emerald-50 text-boxwood'
                                  : seat.status === 'CANCELLED'
                                    ? 'border-punch-rose bg-rose-50 text-punch-rose'
                                    : 'border-hairline bg-stock text-muted-ink'
                              }`}
                            >
                              {seat.status.toLowerCase()}
                            </span>
                          </div>

                          {ticket ? (
                            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-ink tabular-nums">
                              <span>Ticket {ticket.ticketCode}</span>
                              <span
                                className={`rounded border px-1.5 py-0.5 font-semibold ${
                                  ticket.status === 'ACTIVE'
                                    ? 'border-boxwood text-boxwood'
                                    : 'border-punch-rose text-punch-rose'
                                }`}
                              >
                                {ticket.status}
                              </span>
                              {ticket.voidedAt && (
                                <span>
                                  Voided {formatDateTime(ticket.voidedAt, booking.event.timezone)}
                                </span>
                              )}
                            </div>
                          ) : (
                            <p className="text-xs text-muted-ink">
                              {seat.status === 'PAID'
                                ? 'Ticket issuance queued'
                                : 'No ticket issued'}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="sm:text-right">
                        <span className="block text-sm font-semibold text-ink tabular-nums">
                          {formatPoisha(seat.netPricePoisha)}
                        </span>
                        <span className="block text-xs text-muted-ink">Net seat price</span>
                        {seat.status === 'CANCELLED' && (
                          <span className="mt-0.5 block text-xs font-medium text-stage-brass tabular-nums">
                            Refunded {formatPoisha(seat.refundPoisha)}
                            {seat.refundRateBps !== null
                              ? ` (${formatPercentFromBps(seat.refundRateBps)})`
                              : ''}
                          </span>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>

          {/* Refund schedule from DB */}
          {refundPreview && refundPreview.tiers.length > 0 && (
            <section className="rounded-md border border-hairline bg-hall p-5">
              <h2 className="font-display text-base font-bold text-ink">
                Cancellation refund schedule
              </h2>
              <p className="mt-1 text-xs text-muted-ink">
                Applied strictly to each seat net price using server time. Service fee and VAT are non-refundable.
              </p>
              <ul className="mt-3 space-y-1.5 text-sm">
                {refundPreview.tiers.map((tier, idx) => {
                  const prevTier = idx > 0 ? refundPreview.tiers[idx - 1] : null;
                  const label =
                    tier.minHoursBefore > 0
                      ? `At least ${tier.minHoursBefore} hours before event`
                      : prevTier
                        ? `Less than ${prevTier.minHoursBefore} hours before event`
                        : 'Any time before event';
                  return (
                    <li
                      key={tier.minHoursBefore}
                      className="flex items-center justify-between border-b border-hairline/70 py-1.5 last:border-b-0 tabular-nums"
                    >
                      <span className="text-muted-ink">{label}</span>
                      <span className="font-semibold text-ink">
                        {formatPercentFromBps(tier.rateBps)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </div>

        {/* Right column: Summary + Cancellation refund preview */}
        <aside className="space-y-4">
          <div className="rounded-md border border-hairline bg-hall">
            <div className="space-y-2.5 p-5 text-sm">
              <h2 className="font-display text-lg font-bold text-ink">Payment summary</h2>
              <div className="flex justify-between">
                <span className="text-muted-ink">Gross</span>
                <span className="tabular-nums text-ink">{formatPoisha(booking.grossPoisha)}</span>
              </div>
              {booking.earlyBirdDiscountPoisha > 0 && (
                <div className="flex justify-between text-boxwood">
                  <span>Early-bird discount</span>
                  <span className="tabular-nums">-{formatPoisha(booking.earlyBirdDiscountPoisha)}</span>
                </div>
              )}
              {booking.bookingDiscountPoisha > 0 && (
                <div className="flex justify-between text-boxwood">
                  <span>
                    Discount{booking.bookingDiscountCode ? ` (${booking.bookingDiscountCode})` : ''}
                  </span>
                  <span className="tabular-nums">-{formatPoisha(booking.bookingDiscountPoisha)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-muted-ink">Service fee</span>
                <span className="tabular-nums text-ink">{formatPoisha(booking.serviceFeePoisha)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-ink">VAT</span>
                <span className="tabular-nums text-ink">{formatPoisha(booking.vatPoisha)}</span>
              </div>
            </div>
            <div className="ticket-perforated-top space-y-2 p-5">
              <div className="flex items-baseline justify-between">
                <span className="text-sm font-medium text-ink">Total payable</span>
                <span className="font-display text-xl font-bold text-ink tabular-nums">
                  {formatPoisha(booking.payablePoisha)}
                </span>
              </div>
              {booking.totalRefundedPoisha > 0 && (
                <div className="flex items-baseline justify-between text-sm text-stage-brass">
                  <span>Total refunded</span>
                  <span className="font-semibold tabular-nums">
                    {formatPoisha(booking.totalRefundedPoisha)}
                  </span>
                </div>
              )}
            </div>
          </div>

          {canCancel && refundPreview && (
            <div
              aria-label="Refund preview"
              className="space-y-4 rounded-md border border-hairline bg-hall p-5"
            >
              <div>
                <h2 className="font-display text-base font-bold text-ink">
                  Cancel seats and refund preview
                </h2>
                <p className="mt-1 text-xs text-muted-ink tabular-nums">
                  Current tier: <span className="font-semibold text-ink">{formatPercentFromBps(refundPreview.rateBps)}</span>{' '}
                  ({refundPreview.hoursBeforeEvent >= 0
                    ? `${Math.floor(refundPreview.hoursBeforeEvent)}h before event`
                    : 'event started'})
                </p>
              </div>

              {selectedSeatCodes.length === 0 ? (
                <p className="text-xs text-muted-ink">
                  Check one or more paid seats on the left to preview the refund before confirming cancellation.
                </p>
              ) : (
                <div className="space-y-2 rounded border border-hairline bg-stock p-3 text-xs">
                  {refundPreview.perSeat.map((item) => (
                    <div key={item.seatCode} className="flex justify-between tabular-nums">
                      <span className="font-medium text-ink">{item.seatCode}</span>
                      <span className="text-ink">{formatPoisha(item.refundPoisha)}</span>
                    </div>
                  ))}
                  <div className="flex justify-between border-t border-hairline pt-2 text-sm font-bold text-ink tabular-nums">
                    <span>Estimated refund</span>
                    <span>{formatPoisha(refundPreview.totalRefundPoisha)}</span>
                  </div>
                </div>
              )}

              {!confirmingCancel ? (
                <button
                  type="button"
                  disabled={selectedSeatCodes.length === 0 || cancelling}
                  onClick={() => setConfirmingCancel(true)}
                  className="w-full rounded border border-punch-rose bg-hall px-4 py-2.5 text-sm font-semibold text-punch-rose transition-colors hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Cancel selected seats
                </button>
              ) : (
                <div className="space-y-3 rounded border border-punch-rose bg-rose-50 p-3 text-xs text-punch-rose">
                  <p className="font-semibold">
                    Confirm cancelling {selectedSeatCodes.join(', ')}?
                  </p>
                  <p>
                    These seats will be released immediately and their tickets will be permanently marked void.
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={cancelling}
                      onClick={() => void handleConfirmCancel()}
                      className="flex-1 rounded bg-punch-rose px-3 py-2 text-xs font-semibold text-hall hover:opacity-90 disabled:opacity-50"
                    >
                      {cancelling ? 'Cancelling...' : 'Confirm cancellation'}
                    </button>
                    <button
                      type="button"
                      disabled={cancelling}
                      onClick={() => setConfirmingCancel(false)}
                      className="rounded border border-hairline bg-hall px-3 py-2 text-xs font-medium text-ink hover:bg-stock"
                    >
                      Keep seats
                    </button>
                  </div>
                </div>
              )}

              <p className="text-xs text-muted-ink">
                Service fee and VAT are non-refundable. Final refund amount is calculated by the server at confirmation time.
              </p>
            </div>
          )}
        </aside>
      </div>
    </main>
  );
}
