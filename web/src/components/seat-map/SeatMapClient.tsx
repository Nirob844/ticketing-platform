'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/components/auth/AuthProvider';
import { SeatButton } from '@/components/seat-map/SeatButton';
import { SeatLegend } from '@/components/seat-map/SeatLegend';
import { SocketConnectionStatus, useSeatMapSocket } from '@/hooks/useSeatMapSocket';
import { useServerClock } from '@/hooks/useServerClock';
import { ApiError, apiFetch, formatPoisha } from '@/lib/api';
import {
  EventSeatMapResponse,
  EventSeatMapSeat,
  SeatStateEvent,
  ValidationViolation,
} from '@/lib/types';

function formatEventDate(iso: string, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'long',
      timeStyle: 'short',
      timeZone: timezone,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function connectionBadge(status: SocketConnectionStatus): {
  dot: string;
  label: string;
  text: string;
} {
  switch (status) {
    case 'connected':
      return { dot: 'bg-boxwood', label: 'Live updates active', text: 'text-boxwood' };
    case 'reconnecting':
      return { dot: 'bg-stage-brass', label: 'Reconnecting', text: 'text-stage-brass' };
    case 'connecting':
      return { dot: 'bg-muted-ink', label: 'Connecting', text: 'text-muted-ink' };
    default:
      return { dot: 'bg-punch-rose', label: 'Offline', text: 'text-punch-rose' };
  }
}

export function SeatMapClient({ eventId }: { eventId: string }) {
  const router = useRouter();
  const { user } = useAuth();

  const [mapData, setMapData] = useState<EventSeatMapResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeSectionCode, setActiveSectionCode] = useState<string>('');

  const [selectedCodes, setSelectedCodes] = useState<string[]>([]);
  const [conflictCodes, setConflictCodes] = useState<string[]>([]);
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);
  const [violations, setViolations] = useState<ValidationViolation[]>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [couponCode, setCouponCode] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // One stable Idempotency-Key per unique selection intent so rapid double-clicks return the same hold (TC-15)
  const idempotencyKeyRef = useRef<string | null>(null);
  const selectedCodesRef = useRef<string[]>([]);
  selectedCodesRef.current = selectedCodes;

  const { syncServerTime } = useServerClock();

  const loadSeatMap = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await apiFetch<EventSeatMapResponse>(`/events/${eventId}/seats`);
      setMapData(res);
      syncServerTime(res.serverTime);
      setActiveSectionCode((prev) =>
        prev && res.sections.some((s) => s.code === prev)
          ? prev
          : res.sections[0]?.code ?? '',
      );
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : 'Could not load the seat map. Check your connection and try again.',
      );
    } finally {
      setLoading(false);
    }
  }, [eventId, syncServerTime]);

  useEffect(() => {
    setLoading(true);
    void loadSeatMap();
  }, [loadSeatMap]);

  const handleSeatDelta = useCallback((ev: SeatStateEvent) => {
    const takenNow: string[] = [];

    setMapData((prev) => {
      if (!prev) return prev;
      const changeMap = new Map(ev.changes.map((c) => [c.seatId, c]));
      return {
        ...prev,
        currentSeq: Math.max(prev.currentSeq, ev.seq),
        sections: prev.sections.map((sec) => ({
          ...sec,
          rows: sec.rows.map((row) => ({
            ...row,
            seats: row.seats.map((seat) => {
              const ch = changeMap.get(seat.id);
              if (!ch) return seat;
              if (ch.status !== 'AVAILABLE' && selectedCodesRef.current.includes(seat.seatCode)) {
                takenNow.push(seat.seatCode);
              }
              return {
                ...seat,
                status: ch.status,
                heldByMe: ch.status === 'AVAILABLE' ? false : seat.heldByMe,
                holdExpiresAt: ch.status === 'AVAILABLE' ? null : seat.holdExpiresAt,
              };
            }),
          })),
        })),
      };
    });

    // Conflict handling: indicate taken seat(s) and preserve the rest of the selection
    if (takenNow.length > 0) {
      const takenSet = new Set(takenNow);
      idempotencyKeyRef.current = null;
      setSelectedCodes((prev) => prev.filter((code) => !takenSet.has(code)));
      setConflictCodes((prev) => [...new Set([...prev, ...takenNow])]);
      setConflictMessage(
        `${takenNow.sort().join(', ')} just became unavailable. Your remaining seats are still selected.`,
      );
    }

    // Clear conflict badge if a previously taken seat opens back up
    const reopened = ev.changes
      .filter((c) => c.status === 'AVAILABLE')
      .map((c) => c.seatCode);
    if (reopened.length > 0) {
      const reopenSet = new Set(reopened);
      setConflictCodes((prev) => prev.filter((code) => !reopenSet.has(code)));
    }
  }, []);

  const { status: wsStatus } = useSeatMapSocket({
    eventId: mapData?.event.id ?? null,
    initialSeq: mapData?.currentSeq ?? 0,
    onDelta: handleSeatDelta,
    onRequireSnapshot: loadSeatMap,
  });

  const seatLookup = useMemo(() => {
    const map = new Map<
      string,
      { seat: EventSeatMapSeat; sectionName: string; pricePoisha: number }
    >();
    if (!mapData) return map;
    for (const sec of mapData.sections) {
      for (const row of sec.rows) {
        for (const seat of row.seats) {
          map.set(seat.seatCode, {
            seat,
            sectionName: sec.name,
            pricePoisha: sec.pricePoisha,
          });
        }
      }
    }
    return map;
  }, [mapData]);

  const activeSection = useMemo(
    () => mapData?.sections.find((s) => s.code === activeSectionCode) ?? mapData?.sections[0] ?? null,
    [mapData, activeSectionCode],
  );

  const hasCouponPromo = Boolean(
    mapData?.event.promotions.some((p) => p.requiresCoupon),
  );

  const selectedEstimatedGrossPoisha = useMemo(
    () =>
      selectedCodes.reduce((sum, code) => sum + (seatLookup.get(code)?.pricePoisha ?? 0), 0),
    [selectedCodes, seatLookup],
  );

  const toggleSeat = (seatCode: string) => {
    idempotencyKeyRef.current = null;
    setSubmitError(null);
    setViolations([]);
    setConflictCodes((prev) => prev.filter((c) => c !== seatCode));
    setConflictMessage(null);
    setSelectedCodes((prev) =>
      prev.includes(seatCode)
        ? prev.filter((c) => c !== seatCode)
        : [...prev, seatCode].sort(),
    );
  };

  const handleHoldSeats = async () => {
    if (!mapData || selectedCodes.length === 0) return;

    if (!user) {
      router.push(`/login?next=${encodeURIComponent(`/events/${mapData.event.slug}`)}`);
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    setViolations([]);
    setConflictMessage(null);

    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `hold-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }

    try {
      const res = await apiFetch<{ bookingId: string; serverTime: string }>('/holds', {
        method: 'POST',
        headers: {
          'Idempotency-Key': idempotencyKeyRef.current,
        },
        body: JSON.stringify({
          eventId: mapData.event.id,
          seatCodes: selectedCodes,
          ...(couponCode.trim() ? { couponCode: couponCode.trim() } : {}),
        }),
      });
      syncServerTime(res.serverTime);
      idempotencyKeyRef.current = null;
      router.push(`/checkout/${res.bookingId}`);
    } catch (err) {
      idempotencyKeyRef.current = null;
      if (err instanceof ApiError) {
        if (err.statusCode === 401) {
          router.push(`/login?next=${encodeURIComponent(`/events/${mapData.event.slug}`)}`);
          return;
        }
        if (err.statusCode === 409 && err.seats && err.seats.length > 0) {
          const takenSet = new Set(err.seats);
          setSelectedCodes((prev) => prev.filter((code) => !takenSet.has(code)));
          setConflictCodes((prev) => [...new Set([...prev, ...err.seats!])]);
          setConflictMessage(
            `${err.seats.join(', ')} just became unavailable. Your remaining seats are still selected.`,
          );
          void loadSeatMap();
          return;
        }
        if (err.statusCode === 422 && err.violations && err.violations.length > 0) {
          setViolations(err.violations);
          return;
        }
        setSubmitError(err.message);
      } else {
        setSubmitError('Could not place your hold. Check your connection and try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <main className="space-y-6" aria-label="Loading seat map">
        <div className="space-y-2">
          <div className="h-8 w-64 animate-pulse rounded bg-hairline/60" />
          <div className="h-4 w-48 animate-pulse rounded bg-hairline/40" />
        </div>
        <div className="h-10 w-full max-w-md animate-pulse rounded bg-hairline/50" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_320px]">
          <div className="h-96 animate-pulse rounded-md border border-hairline bg-hall" />
          <div className="hidden h-72 animate-pulse rounded-md border border-hairline bg-hall lg:block" />
        </div>
      </main>
    );
  }

  if (loadError || !mapData) {
    return (
      <main className="mx-auto max-w-lg py-10">
        <div
          role="alert"
          className="rounded-md border border-punch-rose bg-rose-50 p-6 text-punch-rose"
        >
          <h1 className="font-display text-xl font-bold">Could not load seat map</h1>
          <p className="mt-2 text-sm">{loadError ?? 'Event not found.'}</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => {
                setLoading(true);
                void loadSeatMap();
              }}
              className="rounded bg-punch-rose px-4 py-2 text-sm font-medium text-hall hover:opacity-90"
            >
              Try again
            </button>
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

  const badge = connectionBadge(wsStatus);
  const maxSeats = mapData.event.maxSeatsPerBooking;
  const holdMinutes = Math.round(mapData.event.holdDurationSeconds / 60);

  return (
    <main className="space-y-6 pb-28 lg:pb-8">
      {/* Event header */}
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-[-0.02em] text-ink">
            {mapData.event.title}
          </h1>
          <p className="mt-1 text-sm text-muted-ink">
            {mapData.event.venue.name}, {mapData.event.venue.city}
          </p>
          <p className="mt-0.5 text-sm font-medium text-ink tabular-nums">
            {formatEventDate(mapData.event.startsAt, mapData.event.timezone)} ({mapData.event.timezone})
          </p>
        </div>

        <div
          aria-live="polite"
          className={`inline-flex w-fit items-center gap-2 rounded-full border border-hairline bg-hall px-3 py-1.5 text-xs font-medium ${badge.text}`}
        >
          <span className={`h-2 w-2 rounded-full ${badge.dot}`} aria-hidden="true" />
          <span>{badge.label}</span>
        </div>
      </header>

      {/* Reconnecting / offline banner (Part D mandatory UI state) */}
      {wsStatus === 'reconnecting' && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-md border border-stage-brass bg-amber-50 px-4 py-3 text-sm font-medium text-stage-brass"
        >
          Live connection interrupted. Reconnecting and syncing the latest seat changes automatically.
        </div>
      )}

      {wsStatus === 'disconnected' && (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-punch-rose bg-rose-50 px-4 py-3 text-sm text-punch-rose"
        >
          <span className="font-medium">
            Live updates are offline. Refresh the seat map to see the latest availability.
          </span>
          <button
            type="button"
            onClick={() => void loadSeatMap()}
            className="rounded border border-punch-rose bg-hall px-3 py-1 text-xs font-semibold text-punch-rose hover:bg-rose-100"
          >
            Reload seat map
          </button>
        </div>
      )}

      {/* Conflict / validation feedback */}
      {conflictMessage && (
        <div
          role="alert"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-punch-rose bg-rose-50 px-4 py-3 text-sm text-punch-rose"
        >
          <span className="font-medium">{conflictMessage}</span>
          <button
            type="button"
            onClick={() => {
              setConflictMessage(null);
              setConflictCodes([]);
            }}
            className="text-xs font-semibold underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {violations.length > 0 && (
        <div
          role="alert"
          aria-live="polite"
          className="space-y-1.5 rounded-md border border-punch-rose bg-rose-50 px-4 py-3 text-sm text-punch-rose"
        >
          <p className="font-semibold">Fix these selection issues to hold your seats:</p>
          <ul className="list-inside list-disc space-y-1">
            {violations.map((v, idx) => (
              <li key={`${v.rule_id}-${idx}`}>
                <span className="font-medium">{v.message}</span>
                {v.seats.length > 0 && (
                  <span className="ml-1 text-xs tabular-nums">({v.seats.join(', ')})</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {submitError && (
        <div
          role="alert"
          className="rounded-md border border-punch-rose bg-rose-50 px-4 py-3 text-sm font-medium text-punch-rose"
        >
          {submitError}
        </div>
      )}

      {/* Section tabs (100% DB-driven — D5 mobile-first!) */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div
          role="tablist"
          aria-label="Event sections"
          className="flex gap-2 overflow-x-auto pb-1"
        >
          {mapData.sections.map((sec) => {
            const active = activeSection?.code === sec.code;
            return (
              <button
                key={sec.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveSectionCode(sec.code)}
                className={`shrink-0 rounded border px-3.5 py-2 text-sm font-medium tabular-nums transition-colors ${
                  active
                    ? 'border-boxwood bg-boxwood text-hall'
                    : 'border-hairline bg-hall text-ink hover:border-boxwood'
                }`}
              >
                {sec.name} ({formatPoisha(sec.pricePoisha)})
              </button>
            );
          })}
        </div>

        <p className="text-xs text-muted-ink">
          Up to {maxSeats} seats per booking. Holds last {holdMinutes} minutes.
        </p>
      </div>

      {/* Main layout: left Auditorium Hall + right Perforated Ticket Stub Summary */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_320px] lg:items-start">
        <section
          aria-label={activeSection ? `${activeSection.name} seating chart` : 'Seating chart'}
          className="rounded-md border border-hairline bg-hall"
        >
          <div className="border-b border-hairline px-4 py-3 sm:px-5">
            <SeatLegend />
          </div>

          <div className="p-4 sm:p-6">
            {/* Stage reference bar */}
            <div className="mx-auto mb-6 max-w-lg rounded-b-xl border-b-4 border-stage-brass bg-stock py-2 text-center text-sm font-medium text-ink">
              Stage facing rows
            </div>

            {!activeSection || activeSection.rows.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-ink">
                No seats are configured for this section.
              </p>
            ) : (
              <div className="overflow-x-auto pb-2">
                <div className="inline-flex min-w-full flex-col gap-2.5">
                  {activeSection.rows.map((row) => (
                    <div key={row.id} className="flex items-center gap-2">
                      {/* Sticky row label stays visible on 360px horizontal pan */}
                      <span
                        aria-hidden="true"
                        className="sticky left-0 z-10 inline-flex h-10 w-8 shrink-0 items-center justify-center rounded border border-hairline bg-stock text-xs font-bold text-ink"
                      >
                        {row.rowLabel}
                      </span>
                      <div
                        role="group"
                        aria-label={`Row ${row.rowLabel}`}
                        className="flex items-center gap-1.5"
                      >
                        {row.seats.map((seat) => (
                          <SeatButton
                            key={seat.id}
                            seat={seat}
                            sectionName={activeSection.name}
                            pricePoisha={activeSection.pricePoisha}
                            selected={selectedCodes.includes(seat.seatCode)}
                            conflicted={conflictCodes.includes(seat.seatCode)}
                            onToggle={toggleSeat}
                          />
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Desktop ticket-stub summary */}
        <aside
          aria-label="Selection summary"
          className="hidden rounded-md border border-hairline bg-hall lg:sticky lg:top-6 lg:block"
        >
          <div className="p-5">
            <h2 className="font-display text-lg font-bold text-ink">
              Selected seats ({selectedCodes.length}/{maxSeats})
            </h2>

            {selectedCodes.length === 0 ? (
              <p className="mt-3 text-sm text-muted-ink">
                Select available seats on the chart to estimate price and place an {holdMinutes}-minute hold.
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-hairline text-sm">
                {selectedCodes.map((code) => {
                  const info = seatLookup.get(code);
                  return (
                    <li key={code} className="flex items-center justify-between py-2">
                      <div>
                        <span className="font-semibold text-ink tabular-nums">{code}</span>
                        {info && (
                          <span className="ml-2 text-xs text-muted-ink">{info.sectionName}</span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="tabular-nums text-ink">
                          {info ? formatPoisha(info.pricePoisha) : '-'}
                        </span>
                        <button
                          type="button"
                          onClick={() => toggleSeat(code)}
                          aria-label={`Remove seat ${code}`}
                          className="text-xs font-medium text-punch-rose hover:underline"
                        >
                          Remove
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="ticket-perforated-top space-y-4 p-5">
            <div className="flex items-baseline justify-between text-sm">
              <span className="text-muted-ink">Before discounts and fees</span>
              <span className="font-display text-xl font-bold text-ink tabular-nums">
                {formatPoisha(selectedEstimatedGrossPoisha)}
              </span>
            </div>

            {hasCouponPromo && (
              <div>
                <label
                  htmlFor="coupon-desktop"
                  className="mb-1 block text-xs font-medium text-muted-ink"
                >
                  Coupon code (optional)
                </label>
                <input
                  id="coupon-desktop"
                  type="text"
                  maxLength={64}
                  value={couponCode}
                  onChange={(e) => {
                    idempotencyKeyRef.current = null;
                    setCouponCode(e.target.value);
                  }}
                  placeholder="Enter code"
                  className="w-full rounded border border-hairline bg-hall px-3 py-2 text-sm text-ink placeholder:text-muted-ink/70"
                />
              </div>
            )}

            <button
              type="button"
              disabled={selectedCodes.length === 0 || submitting}
              onClick={() => void handleHoldSeats()}
              className="w-full rounded bg-boxwood px-4 py-2.5 text-sm font-semibold text-hall transition-colors hover:bg-boxwood-dark disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting
                ? 'Holding seats...'
                : user
                  ? 'Hold seats'
                  : 'Sign in to hold seats'}
            </button>

            <p className="text-xs text-muted-ink">
              Final discounts, service fee, VAT, and payable total are calculated on the server when your hold starts.
            </p>
          </div>
        </aside>
      </div>

      {/* Mobile sticky bottom selection bar (360px friendly — D5!) */}
      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-hairline bg-hall px-4 py-3 lg:hidden">
        <div className="mx-auto flex max-w-6xl flex-col gap-2">
          {hasCouponPromo && selectedCodes.length > 0 && (
            <input
              type="text"
              aria-label="Coupon code (optional)"
              maxLength={64}
              value={couponCode}
              onChange={(e) => {
                idempotencyKeyRef.current = null;
                setCouponCode(e.target.value);
              }}
              placeholder="Coupon code (optional)"
              className="w-full rounded border border-hairline bg-stock px-3 py-1.5 text-sm text-ink"
            />
          )}
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-ink tabular-nums">
                {selectedCodes.length === 0
                  ? 'No seats selected'
                  : `${selectedCodes.length} selected (${selectedCodes.join(', ')})`}
              </p>
              <p className="text-xs text-muted-ink tabular-nums">
                {formatPoisha(selectedEstimatedGrossPoisha)} before discounts and fees
              </p>
            </div>
            <button
              type="button"
              disabled={selectedCodes.length === 0 || submitting}
              onClick={() => void handleHoldSeats()}
              className="shrink-0 rounded bg-boxwood px-4 py-2.5 text-sm font-semibold text-hall disabled:opacity-50"
            >
              {submitting ? 'Holding...' : user ? 'Hold seats' : 'Sign in'}
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
