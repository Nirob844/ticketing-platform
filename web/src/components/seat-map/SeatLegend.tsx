export function SeatLegend() {
  return (
    <div
      aria-label="Seat status legend"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-ink"
    >
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="inline-flex h-5 w-5 items-center justify-center rounded border border-boxwood bg-hall text-[10px] font-medium text-boxwood"
        >
          1
        </span>
        Available
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="inline-flex h-5 w-5 items-center justify-center rounded border border-boxwood bg-boxwood text-[10px] font-bold text-hall"
        >
          ✓
        </span>
        Selected
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="inline-flex h-5 w-5 items-center justify-center rounded border border-dashed border-boxwood bg-emerald-50 text-[10px] font-bold text-boxwood"
        >
          ◷
        </span>
        Held by you
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="seat-hatched inline-flex h-5 w-5 items-center justify-center rounded border border-stage-brass text-[10px] font-bold text-stage-brass"
        >
          H
        </span>
        Held by others
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="inline-flex h-5 w-5 items-center justify-center rounded border border-hairline bg-sold-fill text-[10px] font-bold text-muted-ink"
        >
          ×
        </span>
        Sold
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="inline-flex h-5 w-5 items-center justify-center rounded border-2 border-punch-rose bg-rose-50 text-[10px] font-bold text-punch-rose"
        >
          !
        </span>
        Just taken
      </span>
    </div>
  );
}
