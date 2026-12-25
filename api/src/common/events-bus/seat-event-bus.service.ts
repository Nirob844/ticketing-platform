import { Injectable, Logger } from '@nestjs/common';
import { SeatStateEventPayload } from './seat-event.types';

export type SeatEventListener = (event: SeatStateEventPayload) => void;

/**
 * In-process post-commit event bus decoupling DB transaction services
 * (holds, payments, bookings, worker) from the Socket.IO realtime gateway.
 */
@Injectable()
export class SeatEventBusService {
  private readonly logger = new Logger(SeatEventBusService.name);
  private readonly listeners = new Set<SeatEventListener>();

  subscribe(listener: SeatEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: SeatStateEventPayload): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        // Never allow a broadcast listener failure to corrupt an already-committed request
        this.logger.warn(
          `Seat event listener failed for event=${event.eventId} seq=${event.seq}: ${String(err)}`,
        );
      }
    }
  }
}
