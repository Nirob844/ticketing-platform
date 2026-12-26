'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { apiFetch, formatPoisha } from '@/lib/api';
import { EventSummary } from '@/lib/types';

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

export default function HomePage() {
  const [events, setEvents] = useState<EventSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadEvents = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ events: EventSummary[] }>('/events');
      setEvents(res.events);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not load events. Try again in a moment.',
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadEvents();
  }, []);

  return (
    <main className="space-y-8">
      <header className="max-w-[68ch]">
        <h1 className="font-display text-3xl font-bold tracking-[-0.02em] text-ink sm:text-4xl">
          Live events
        </h1>
        <p className="mt-2 text-base leading-relaxed text-muted-ink">
          Choose an event to inspect live seat availability, place an 8-minute hold, and complete payment.
        </p>
      </header>

      {loading && (
        <div className="space-y-4" aria-label="Loading events">
          <div className="h-44 animate-pulse rounded-md border border-hairline bg-hall" />
          <div className="h-44 animate-pulse rounded-md border border-hairline bg-hall" />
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
            onClick={() => void loadEvents()}
            className="mt-3 rounded border border-punch-rose bg-hall px-3.5 py-1.5 font-medium text-punch-rose hover:bg-rose-100"
          >
            Try again
          </button>
        </div>
      )}

      {!loading && !error && events.length === 0 && (
        <section className="rounded-md border border-hairline bg-hall p-8">
          <h2 className="font-display text-xl font-semibold text-ink">No published events</h2>
          <p className="mt-1.5 text-sm text-muted-ink">
            There are no open events available for booking right now. Check back after the organizer publishes a schedule.
          </p>
        </section>
      )}

      {!loading && !error && events.length > 0 && (
        <div className="space-y-4">
          {events.map((ev) => {
            const minPrice = Math.min(...ev.sections.map((s) => s.pricePoisha));
            return (
              <article
                key={ev.id}
                className="flex flex-col justify-between gap-6 rounded-md border border-hairline bg-hall p-5 sm:p-6 md:flex-row md:items-center"
              >
                <div className="space-y-3">
                  <div>
                    <h2 className="font-display text-2xl font-bold tracking-[-0.02em] text-ink">
                      {ev.title}
                    </h2>
                    <p className="mt-1 text-sm text-muted-ink">
                      {ev.venue.name}, {ev.venue.city}
                    </p>
                    <p className="mt-0.5 text-sm font-medium text-ink tabular-nums">
                      {formatEventDate(ev.startsAt, ev.timezone)} ({ev.timezone})
                    </p>
                  </div>

                  {ev.description && (
                    <p className="max-w-[65ch] text-sm text-muted-ink">{ev.description}</p>
                  )}

                  <div className="flex flex-wrap gap-2">
                    {ev.sections.map((sec) => (
                      <span
                        key={sec.id}
                        className="rounded border border-hairline bg-stock px-2.5 py-1 text-xs font-medium text-ink tabular-nums"
                      >
                        {sec.name} {formatPoisha(sec.pricePoisha)}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="flex shrink-0 flex-row items-center justify-between gap-4 border-t border-hairline pt-4 md:flex-col md:items-end md:border-l md:border-t-0 md:pl-6 md:pt-0">
                  <div className="md:text-right">
                    <span className="block text-xs text-muted-ink">Seats from</span>
                    <span className="font-display text-2xl font-bold text-ink tabular-nums">
                      {Number.isFinite(minPrice) ? formatPoisha(minPrice) : '-'}
                    </span>
                  </div>
                  <Link
                    href={`/events/${ev.slug}`}
                    className="rounded bg-boxwood px-5 py-2.5 text-sm font-semibold text-hall transition-colors hover:bg-boxwood-dark"
                  >
                    Select seats
                  </Link>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </main>
  );
}
