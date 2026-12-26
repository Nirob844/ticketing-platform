'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export interface CountdownState {
  remainingMs: number;
  remainingSeconds: number;
  formatted: string; // MM:SS
  isExpired: boolean;
}

function formatCountdown(ms: number): CountdownState {
  const clamped = Math.max(0, ms);
  const totalSeconds = Math.ceil(clamped / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return {
    remainingMs: clamped,
    remainingSeconds: totalSeconds,
    formatted: `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`,
    isExpired: clamped <= 0,
  };
}

/**
 * Server-authoritative clock hook.
 * Computes offset from the API's `serverTime` so countdowns never rely on the browser's
 * potentially skewed clock and survive page refreshes accurately.
 */
export function useServerClock(
  initialServerTimeIso?: string | null,
  targetExpiresAtIso?: string | null,
) {
  const offsetRef = useRef<number>(0);
  const [serverNowMs, setServerNowMs] = useState<number>(() =>
    initialServerTimeIso ? new Date(initialServerTimeIso).getTime() : 0,
  );

  const syncServerTime = useCallback((serverTimeIso: string | null | undefined) => {
    if (!serverTimeIso) return;
    const parsed = new Date(serverTimeIso).getTime();
    if (Number.isNaN(parsed)) return;
    offsetRef.current = parsed - Date.now();
    setServerNowMs(parsed);
  }, []);

  useEffect(() => {
    if (initialServerTimeIso) {
      syncServerTime(initialServerTimeIso);
    }
  }, [initialServerTimeIso, syncServerTime]);

  useEffect(() => {
    if (!targetExpiresAtIso) return;
    setServerNowMs(Date.now() + offsetRef.current);

    const timer = window.setInterval(() => {
      setServerNowMs(Date.now() + offsetRef.current);
    }, 1000);

    return () => window.clearInterval(timer);
  }, [targetExpiresAtIso]);

  const getServerNowMs = useCallback(() => Date.now() + offsetRef.current, []);

  const countdown: CountdownState | null =
    targetExpiresAtIso && serverNowMs > 0
      ? formatCountdown(new Date(targetExpiresAtIso).getTime() - serverNowMs)
      : null;

  return {
    serverNowMs,
    countdown,
    syncServerTime,
    getServerNowMs,
  };
}

