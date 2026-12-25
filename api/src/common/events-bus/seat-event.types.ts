export type SeatTransitionStatus = 'AVAILABLE' | 'HELD' | 'PAID';

export interface SeatChangeItem {
  seatId: string;
  seatCode: string;
  rowId: string;
  sectionId: string;
  status: SeatTransitionStatus;
  bookingId?: string;
}

export interface SeatStateEventPayload {
  eventId: string;
  seq: number;
  reason: 'HOLD' | 'EXPIRE' | 'PAID' | 'LATE_RECLAIM' | 'CANCEL';
  changes: SeatChangeItem[];
  createdAt: string;
}
