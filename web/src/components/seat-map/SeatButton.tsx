'use client';

import { formatPoisha } from '@/lib/api';
import { EventSeatMapSeat } from '@/lib/types';

interface SeatButtonProps {
  seat: EventSeatMapSeat;
  sectionName: string;
  pricePoisha: number;
  selected: boolean;
  conflicted: boolean;
  onToggle: (seatCode: string) => void;
}

export function SeatButton({
  seat,
  sectionName,
  pricePoisha,
  selected,
  conflicted,
  onToggle,
}: SeatButtonProps) {
  const isAvailable = seat.status === 'AVAILABLE';
  const isSold = seat.status === 'PAID';
  const isHeldByMe = seat.status === 'HELD' && seat.heldByMe;
  const isHeldByOthers = seat.status === 'HELD' && !seat.heldByMe;

  const isDisabled = !isAvailable;

  let stateLabel = 'Available';
  let symbol: string = String(seat.seatNumber);
  let styleClass =
    'border-boxwood bg-hall text-ink hover:bg-emerald-50 cursor-pointer';

  if (conflicted) {
    stateLabel = 'Just taken by another buyer';
    symbol = '!';
    styleClass =
      'border-2 border-punch-rose bg-rose-50 text-punch-rose ring-2 ring-punch-rose/30 cursor-not-allowed';
  } else if (isSold) {
    stateLabel = 'Sold';
    symbol = '×';
    styleClass = 'border-hairline bg-sold-fill text-muted-ink cursor-not-allowed';
  } else if (isHeldByMe) {
    stateLabel = 'Held by you';
    symbol = '◷';
    styleClass =
      'border border-dashed border-boxwood bg-emerald-50 text-boxwood cursor-not-allowed';
  } else if (isHeldByOthers) {
    stateLabel = 'Held by another buyer';
    symbol = 'H';
    styleClass = 'seat-hatched border-stage-brass text-stage-brass cursor-not-allowed';
  } else if (selected) {
    stateLabel = 'Selected';
    symbol = '✓';
    styleClass =
      'border-boxwood bg-boxwood text-hall font-bold hover:bg-boxwood-dark cursor-pointer';
  }

  return (
    <button
      type="button"
      disabled={isDisabled}
      aria-pressed={selected}
      aria-label={`Seat ${seat.seatCode}, ${sectionName}, ${formatPoisha(pricePoisha)}, ${stateLabel}`}
      title={`${seat.seatCode} (${stateLabel})`}
      onClick={() => onToggle(seat.seatCode)}
      className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded border text-xs font-medium tabular-nums transition-colors ${styleClass}`}
    >
      <span aria-hidden="true">{symbol}</span>
    </button>
  );
}
