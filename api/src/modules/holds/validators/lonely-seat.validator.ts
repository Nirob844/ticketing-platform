export interface ValidationViolation {
  rule_id: string;
  seats: string[];
  message: string;
}

export interface RowSeatState {
  rowLabel: string;
  seatCount: number;
  takenSeatNumbers: number[]; // sold + active holds BEFORE current selection
  selectedSeatNumbers: number[]; // customer's current selection in this row
}

function isIsolatedFreeSeat(seatNum: number, seatCount: number, taken: Set<number>): boolean {
  if (taken.has(seatNum)) return false;
  const leftTaken = seatNum === 1 || taken.has(seatNum - 1);
  const rightTaken = seatNum === seatCount || taken.has(seatNum + 1);
  return leftTaken && rightTaken;
}

/**
 * Finds all NEW lonely seats created by a selection in a single row.
 * - Already-lonely seats before selection are allowed (TC-04).
 * - Tight D2 exception: allowed ONLY when totalFreeSeatsInRow === 2 AND those 2 seats
 *   are adjacent (|a - b| === 1) AND customer selects exactly 1 of them.
 */
export function findLonelySeatsInRow(row: RowSeatState): string[] {
  const takenBefore = new Set(row.takenSeatNumbers);
  const selectedSet = new Set(row.selectedSeatNumbers);

  if (selectedSet.size === 0) {
    return [];
  }

  const freeBefore: number[] = [];
  for (let n = 1; n <= row.seatCount; n += 1) {
    if (!takenBefore.has(n)) {
      freeBefore.push(n);
    }
  }

  // Tight D2 exception: strictly 2 adjacent free seats left in the entire row
  if (
    freeBefore.length === 2 &&
    Math.abs(freeBefore[0] - freeBefore[1]) === 1 &&
    selectedSet.size === 1 &&
    freeBefore.some((n) => selectedSet.has(n))
  ) {
    return [];
  }

  const alreadyLonely = new Set<number>();
  for (const n of freeBefore) {
    if (isIsolatedFreeSeat(n, row.seatCount, takenBefore)) {
      alreadyLonely.add(n);
    }
  }

  const takenAfter = new Set(takenBefore);
  for (const n of selectedSet) {
    takenAfter.add(n);
  }

  const newLonelySeats: string[] = [];
  for (let n = 1; n <= row.seatCount; n += 1) {
    if (takenAfter.has(n)) continue;
    if (alreadyLonely.has(n)) continue;
    if (isIsolatedFreeSeat(n, row.seatCount, takenAfter)) {
      newLonelySeats.push(`${row.rowLabel}-${n}`);
    }
  }

  return newLonelySeats;
}

/**
 * Validates booking seat count limit and no-lonely-seat rule across all touched rows.
 * Returns ALL violations at once (never stops at the first error).
 */
export function validateHoldRules(
  maxSeatsPerBooking: number,
  allSelectedSeatCodes: string[],
  rows: RowSeatState[],
): ValidationViolation[] {
  const violations: ValidationViolation[] = [];

  if (allSelectedSeatCodes.length > maxSeatsPerBooking) {
    violations.push({
      rule_id: 'MAX_SEATS_EXCEEDED',
      seats: [...allSelectedSeatCodes],
      message: `At most ${maxSeatsPerBooking} seats can be booked at once (selected ${allSelectedSeatCodes.length}).`,
    });
  }

  const sortedRows = [...rows].sort((a, b) => a.rowLabel.localeCompare(b.rowLabel, 'en'));
  const lonelySeatCodes: string[] = [];
  for (const row of sortedRows) {
    lonelySeatCodes.push(...findLonelySeatsInRow(row));
  }

  if (lonelySeatCodes.length > 0) {
    violations.push({
      rule_id: 'NO_LONELY_SEAT',
      seats: lonelySeatCodes,
      message: `Selection cannot leave single isolated seat(s): ${lonelySeatCodes.join(', ')}.`,
    });
  }

  return violations;
}
