'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { WS_BASE_URL, apiFetch } from '@/lib/api';
import { SeatEventsResponse, SeatStateEvent } from '@/lib/types';

export type SocketConnectionStatus =
  'idle' | 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

interface UseSeatMapSocketOptions {
  eventId: string | null;
  initialSeq: number;
  onDelta: (event: SeatStateEvent) => void;
  onRequireSnapshot: () => Promise<void> | void;
}

interface JoinEventAck {
  ok: boolean;
  eventId?: string;
  currentSeq?: number;
  error?: string;
}

/**
 * Live seat-map Socket.IO hook with sequence gap detection & automatic reconnect catch-up (D6, TC-21).
 *
 * - Applies sequential deltas immediately (< 1s latency).
 * - If a message arrives with seq > lastSeq + 1, fetches missed deltas via
 *   GET /events/:id/seat-events?afterSeq=... (or triggers full snapshot reload if gap > 500).
 * - On reconnect after network drop, rejoins room and reconciles against server currentSeq.
 */
export function useSeatMapSocket({
  eventId,
  initialSeq,
  onDelta,
  onRequireSnapshot,
}: UseSeatMapSocketOptions) {
  const [status, setStatus] = useState<SocketConnectionStatus>('idle');
  const [lastSeq, setLastSeq] = useState<number>(initialSeq);

  const lastSeqRef = useRef<number>(initialSeq);
  const initialSeqRef = useRef<number>(initialSeq);
  initialSeqRef.current = initialSeq;
  const catchingUpRef = useRef<boolean>(false);
  const hasConnectedOnceRef = useRef<boolean>(false);
  const onDeltaRef = useRef(onDelta);
  const onRequireSnapshotRef = useRef(onRequireSnapshot);

  onDeltaRef.current = onDelta;
  onRequireSnapshotRef.current = onRequireSnapshot;

  const setSyncedSeq = useCallback((seq: number) => {
    if (seq > lastSeqRef.current) {
      lastSeqRef.current = seq;
      setLastSeq(seq);
    }
  }, []);

  useEffect(() => {
    if (initialSeq > lastSeqRef.current) {
      setSyncedSeq(initialSeq);
    }
  }, [initialSeq, setSyncedSeq]);

  const catchUpFrom = useCallback(
    async (resolvedEventId: string, afterSeq: number) => {
      if (catchingUpRef.current) return;
      catchingUpRef.current = true;
      try {
        const res = await apiFetch<SeatEventsResponse>(
          `/events/${resolvedEventId}/seat-events?afterSeq=${afterSeq}`,
        );
        if (res.requiresSnapshot) {
          await onRequireSnapshotRef.current();
          setSyncedSeq(res.currentSeq);
          return;
        }
        for (const ev of res.events) {
          if (ev.seq > lastSeqRef.current) {
            onDeltaRef.current(ev);
            setSyncedSeq(ev.seq);
          }
        }
        setSyncedSeq(res.currentSeq);
      } catch {
        // Fallback: next reconnect or manual retry will resync
      } finally {
        catchingUpRef.current = false;
      }
    },
    [setSyncedSeq],
  );

  useEffect(() => {
    if (!eventId) {
      setStatus('idle');
      return;
    }

    lastSeqRef.current = initialSeqRef.current;
    setLastSeq(initialSeqRef.current);
    hasConnectedOnceRef.current = false;
    setStatus('connecting');

    const socket: Socket = io(`${WS_BASE_URL}/ws/seats`, {
      withCredentials: true,
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
    });

    let activeEventRoomId = eventId;

    const joinAndSync = () => {
      socket.emit('joinEvent', { eventId }, (ack?: JoinEventAck) => {
        if (!ack?.ok || !ack.eventId) return;
        activeEventRoomId = ack.eventId;
        if (typeof ack.currentSeq === 'number' && ack.currentSeq > lastSeqRef.current) {
          void catchUpFrom(ack.eventId, lastSeqRef.current);
        }
      });
    };

    socket.on('connect', () => {
      setStatus('connected');
      joinAndSync();
      hasConnectedOnceRef.current = true;
    });

    socket.on('disconnect', () => {
      setStatus(hasConnectedOnceRef.current ? 'reconnecting' : 'disconnected');
    });

    socket.io.on('reconnect_attempt', () => {
      setStatus('reconnecting');
    });

    socket.on('connect_error', () => {
      setStatus(hasConnectedOnceRef.current ? 'reconnecting' : 'disconnected');
    });

    socket.on('seat_state_event', (ev: SeatStateEvent) => {
      if (!ev || typeof ev.seq !== 'number') return;
      if (ev.seq <= lastSeqRef.current) {
        return;
      }
      if (ev.seq > lastSeqRef.current + 1) {
        void catchUpFrom(activeEventRoomId, lastSeqRef.current);
        return;
      }
      onDeltaRef.current(ev);
      setSyncedSeq(ev.seq);
    });

    return () => {
      socket.emit('leaveEvent', { eventId: activeEventRoomId });
      socket.disconnect();
    };
  }, [eventId, catchUpFrom, setSyncedSeq]);

  return {
    status,
    lastSeq,
    setSyncedSeq,
  };
}
