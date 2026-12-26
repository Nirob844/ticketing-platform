'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useServerClock } from '@/hooks/useServerClock';
import { ApiError, apiFetch, formatPoisha } from '@/lib/api';
import { BookingStatus } from '@/lib/types';

type SimulateAction =
  | 'SUCCEED'
  | 'FAIL'
  | 'SUCCEED_DUPLICATE'
  | 'SUCCEED_LATE';

interface GatewayInfo {
  serverTime: string;
  paymentRef: string;
  bookingId: string;
  status: BookingStatus;
  payableBdt: number;
  payablePoisha: number;
  holdExpiresAt: string;
  event: {
    id: string;
    title: string;
    slug: string;
    startsAt: string;
  };
  seats: Array<{
    seatCode: string;
    status: string;
  }>;
  testHooksEnabled: boolean;
}

interface SimulateResponse {
  ok: boolean;
  mode: string;
  queue: string;
  action: SimulateAction;
  paymentRef: string;
  amountBdt: number;
  eventId: string;
  type: 'payment.succeeded' | 'payment.failed';
  queuedJobs: number;
  maxAttemptsPerJob: number;
  message: string;
}

function statusBadgeStyle(status: BookingStatus, isExpired: boolean): {
  classes: string;
  label: string;
} {
  if (status === 'PAID') {
    return { classes: 'border-boxwood bg-emerald-50 text-boxwood', label: 'Paid' };
  }
  if (status === 'PARTIALLY_REFUNDED') {
    return {
      classes: 'border-stage-brass bg-amber-50 text-stage-brass',
      label: 'Partially refunded',
    };
  }
  if (status === 'HELD' && !isExpired) {
    return { classes: 'border-boxwood bg-hall text-boxwood', label: 'Held' };
  }
  if (status === 'EXPIRED' || (status === 'HELD' && isExpired)) {
    return { classes: 'border-punch-rose bg-rose-50 text-punch-rose', label: 'Expired' };
  }
  if (status === 'PAYMENT_FAILED') {
    return {
      classes: 'border-punch-rose bg-rose-50 text-punch-rose',
      label: 'Payment failed',
    };
  }
  if (status === 'LATE_PAYMENT_REFUND_REQUIRED') {
    return {
      classes: 'border-punch-rose bg-rose-50 text-punch-rose',
      label: 'Late payment refund required',
    };
  }
  if (status === 'AMOUNT_MISMATCH') {
    return {
      classes: 'border-punch-rose bg-rose-50 text-punch-rose',
      label: 'Amount mismatch',
    };
  }
  return {
    classes: 'border-hairline bg-stock text-muted-ink',
    label: status.replaceAll('_', ' ').toLowerCase(),
  };
}

export function GatewayClient({ paymentRef }: { paymentRef: string }) {
  const [info, setInfo] = useState<GatewayInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);

  const [submittingAction, setSubmittingAction] = useState<SimulateAction | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [amountOverride, setAmountOverride] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [history, setHistory] = useState<SimulateResponse[]>([]);

  const pollTimerRef = useRef<number | null>(null);

  const clearPoll = () => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => () => clearPoll(), []);

  const fetchInfo = useCallback(
    async (silent = false): Promise<GatewayInfo | null> => {
      if (!silent) {
        setError(null);
        setNotFound(false);
      } else {
        setRefreshing(true);
      }
      try {
        const res = await apiFetch<GatewayInfo>(
          `/gateway/${encodeURIComponent(paymentRef)}`,
        );
        setInfo(res);
        return res;
      } catch (err) {
        if (!silent) {
          if (err instanceof ApiError && err.statusCode === 404) {
            setNotFound(true);
            setError('Payment reference not found.');
          } else {
            setError(
              err instanceof Error
                ? err.message
                : 'Could not load payment gateway details. Try again.',
            );
          }
        }
        return null;
      } finally {
        if (!silent) {
          setLoading(false);
        } else {
          setRefreshing(false);
        }
      }
    },
    [paymentRef],
  );

  useEffect(() => {
    setLoading(true);
    void fetchInfo(false);
  }, [fetchInfo]);

  const targetExpiry = info?.status === 'HELD' ? info.holdExpiresAt : null;
  const { countdown } = useServerClock(info?.serverTime ?? null, targetExpiry);
  const isExpired = Boolean(
    info && (info.status === 'EXPIRED' || (info.status === 'HELD' && countdown?.isExpired)),
  );
  const isWarning = Boolean(
    info?.status === 'HELD' &&
      !isExpired &&
      countdown &&
      countdown.remainingSeconds <= 120,
  );

  const pollStatusAfterSimulation = useCallback(
    (previousStatus: BookingStatus, attempt = 0) => {
      if (attempt >= 8) return;
      pollTimerRef.current = window.setTimeout(async () => {
        const latest = await fetchInfo(true);
        if (latest && latest.status !== previousStatus) {
          return;
        }
        pollStatusAfterSimulation(previousStatus, attempt + 1);
      }, 750);
    },
    [fetchInfo],
  );

  const triggerAction = async (action: SimulateAction) => {
    if (!info) return;
    clearPoll();
    setSubmittingAction(action);
    setSubmitError(null);

    let parsedOverride: number | undefined;
    if (amountOverride.trim() !== '') {
      const value = Number(amountOverride.trim());
      if (!Number.isInteger(value) || value < 0) {
        setSubmitError('Amount override must be a whole non-negative BDT integer.');
        setSubmittingAction(null);
        return;
      }
      parsedOverride = value;
    }

    try {
      const res = await apiFetch<SimulateResponse>('/gateway/simulate', {
        method: 'POST',
        body: JSON.stringify({
          paymentRef: info.paymentRef,
          action,
          ...(parsedOverride !== undefined ? { amountOverride: parsedOverride } : {}),
        }),
      });
      setHistory((prev) => [res, ...prev]);
      pollStatusAfterSimulation(info.status);
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : 'Could not send simulated webhook. Check API and worker status.',
      );
    } finally {
      setSubmittingAction(null);
    }
  };

  if (loading) {
    return (
      <main className="mx-auto max-w-3xl space-y-6" aria-label="Loading payment gateway">
        <div className="space-y-2">
          <div className="h-8 w-64 animate-pulse rounded bg-hairline/60" />
          <div className="h-4 w-80 animate-pulse rounded bg-hairline/40" />
        </div>
        <div className="h-40 animate-pulse rounded-md border border-hairline bg-hall" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="h-28 animate-pulse rounded-md border border-hairline bg-hall" />
          <div className="h-28 animate-pulse rounded-md border border-hairline bg-hall" />
          <div className="h-28 animate-pulse rounded-md border border-hairline bg-hall" />
          <div className="h-28 animate-pulse rounded-md border border-hairline bg-hall" />
        </div>
      </main>
    );
  }

  if (error || !info) {
    return (
      <main className="mx-auto max-w-lg py-10">
        <div
          role="alert"
          className="rounded-md border border-punch-rose bg-rose-50 p-6 text-punch-rose"
        >
          <h1 className="font-display text-xl font-bold">
            {notFound ? 'Payment reference not found' : 'Could not load gateway'}
          </h1>
          <p className="mt-2 text-sm">{error ?? 'No matching payment reference exists.'}</p>
          <div className="mt-5 flex flex-wrap gap-3">
            {!notFound && (
              <button
                type="button"
                onClick={() => {
                  setLoading(true);
                  void fetchInfo(false);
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

  const badge = statusBadgeStyle(info.status, isExpired);
  const busy = submittingAction !== null;

  return (
    <main className="mx-auto max-w-3xl space-y-6 pb-10">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            href={`/checkout/${info.bookingId}`}
            className="text-sm font-medium text-boxwood hover:underline"
          >
            Back to checkout
          </Link>
          <span className="rounded border border-stage-brass bg-amber-50 px-2.5 py-1 text-xs font-medium text-stage-brass">
            Simulated payment gateway
          </span>
        </div>

        <h1 className="font-display text-3xl font-bold tracking-[-0.02em] text-ink">
          Choose a payment outcome
        </h1>
        <p className="max-w-[65ch] text-sm text-muted-ink">
          No real money is charged here. Each button queues a signed HMAC webhook through the BullMQ worker to the API.
        </p>
      </header>

      {/* Summary ticket stub */}
      <section
        aria-label="Payment summary"
        className="rounded-md border border-hairline bg-hall"
      >
        <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1">
            <p className="font-display text-xl font-bold text-ink">{info.event.title}</p>
            <p className="text-sm text-muted-ink tabular-nums">
              Payment ref: <span className="font-semibold text-ink">{info.paymentRef}</span>
            </p>
            <p className="text-sm text-muted-ink tabular-nums">
              Seats: {info.seats.map((s) => s.seatCode).join(', ')}
            </p>
          </div>

          <div className="sm:text-right">
            <span className="block text-xs text-muted-ink">Payable total</span>
            <span className="font-display text-3xl font-bold text-ink tabular-nums">
              {formatPoisha(info.payablePoisha)}
            </span>
          </div>
        </div>

        <div className="ticket-perforated-top flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <span
              className={`inline-flex items-center rounded border px-2.5 py-1 text-xs font-semibold ${badge.classes}`}
            >
              {badge.label}
            </span>

            {info.status === 'HELD' && countdown && !isExpired && (
              <span
                className={`text-sm font-semibold tabular-nums ${
                  isWarning ? 'text-stage-brass' : 'text-boxwood'
                }`}
              >
                Expires in {countdown.formatted}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void fetchInfo(true)}
              className="rounded border border-hairline bg-stock px-3 py-1.5 text-xs font-medium text-ink hover:border-boxwood disabled:opacity-50"
            >
              {refreshing ? 'Refreshing...' : 'Refresh status'}
            </button>
            <Link
              href={`/bookings/${info.bookingId}`}
              className="rounded border border-boxwood bg-hall px-3 py-1.5 text-xs font-semibold text-boxwood hover:bg-emerald-50"
            >
              View booking
            </Link>
          </div>
        </div>
      </section>

      {submitError && (
        <div
          role="alert"
          className="rounded-md border border-punch-rose bg-rose-50 px-4 py-3 text-sm font-medium text-punch-rose"
        >
          {submitError}
        </div>
      )}

      {/* 4 required simulator actions */}
      <section aria-label="Simulator actions" className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void triggerAction('SUCCEED')}
          className="flex flex-col items-start rounded-md border border-boxwood bg-boxwood p-5 text-left text-hall transition-colors hover:bg-boxwood-dark disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span className="font-display text-lg font-bold">
            {submittingAction === 'SUCCEED' ? 'Sending...' : 'Succeed payment'}
          </span>
          <span className="mt-1.5 text-xs leading-relaxed opacity-90">
            Queues one signed payment.succeeded webhook for the exact payable total.
          </span>
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() => void triggerAction('FAIL')}
          className="flex flex-col items-start rounded-md border border-punch-rose bg-hall p-5 text-left text-punch-rose transition-colors hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span className="font-display text-lg font-bold">
            {submittingAction === 'FAIL' ? 'Sending...' : 'Fail payment'}
          </span>
          <span className="mt-1.5 text-xs leading-relaxed text-muted-ink">
            Queues a signed payment.failed webhook. Ignored safely if the booking is already paid.
          </span>
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() => void triggerAction('SUCCEED_DUPLICATE')}
          className="flex flex-col items-start rounded-md border border-hairline bg-hall p-5 text-left text-ink transition-colors hover:border-boxwood disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span className="font-display text-lg font-bold">
            {submittingAction === 'SUCCEED_DUPLICATE'
              ? 'Sending...'
              : 'Send duplicate success'}
          </span>
          <span className="mt-1.5 text-xs leading-relaxed text-muted-ink">
            Queues the same event_id twice to verify idempotent webhook deduplication and single ticket issuance.
          </span>
        </button>

        <button
          type="button"
          disabled={busy || !info.testHooksEnabled}
          onClick={() => void triggerAction('SUCCEED_LATE')}
          className="flex flex-col items-start rounded-md border border-stage-brass bg-amber-50 p-5 text-left text-stage-brass transition-colors hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span className="font-display text-lg font-bold">
            {submittingAction === 'SUCCEED_LATE'
              ? 'Sending...'
              : 'Succeed late (skip wait)'}
          </span>
          <span className="mt-1.5 text-xs leading-relaxed">
            {info.testHooksEnabled
              ? 'Moves hold expiry 9 minutes into the past, then sends payment.succeeded to test late reclaim or refund flagging.'
              : 'Disabled because test hooks are turned off in this environment.'}
          </span>
        </button>
      </section>

      {/* Optional test override for amount mismatch testing */}
      <section className="flex flex-col gap-3 rounded-md border border-hairline bg-hall p-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <label
            htmlFor="amount-override"
            className="block text-sm font-medium text-ink"
          >
            Amount override in whole BDT (optional)
          </label>
          <p className="text-xs text-muted-ink">
            Leave blank to use {info.payableBdt} BDT. Set another amount to test mismatch flagging.
          </p>
        </div>
        <input
          id="amount-override"
          type="number"
          min={0}
          step={1}
          inputMode="numeric"
          value={amountOverride}
          onChange={(e) => setAmountOverride(e.target.value)}
          placeholder={String(info.payableBdt)}
          className="w-full rounded border border-hairline bg-stock px-3 py-2 text-sm text-ink tabular-nums sm:w-40"
        />
      </section>

      {/* Delivery history log */}
      {history.length > 0 && (
        <section
          aria-label="Queued webhook deliveries"
          aria-live="polite"
          className="rounded-md border border-hairline bg-hall"
        >
          <div className="border-b border-hairline px-5 py-3">
            <h2 className="font-display text-base font-bold text-ink">
              Queued webhook deliveries
            </h2>
          </div>
          <ul className="divide-y divide-hairline text-sm">
            {history.map((item, idx) => (
              <li key={`${item.eventId}-${idx}`} className="space-y-1 px-5 py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-ink">
                    {item.action} ({item.type})
                  </span>
                  <span className="text-xs text-muted-ink tabular-nums">
                    {item.eventId}
                  </span>
                </div>
                <p className="text-xs text-muted-ink tabular-nums">
                  {item.message} Amount sent: {item.amountBdt} BDT.
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
