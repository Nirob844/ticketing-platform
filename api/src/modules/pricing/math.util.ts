/**
 * Exact integer half-up multiplication and division: roundHalfUp(value * numerator / denominator).
 * Uses safe JS integer numbers (exact up to 9e15 poisha ≈ 90 trillion BDT) — avoids BigInt JSON crashes.
 * Correct for both even and odd positive denominators because r * 2 >= denominator avoids floor(denom / 2) bias.
 */
export function mulDivHalfUp(value: number, numerator: number, denominator: number): number {
  if (
    !Number.isSafeInteger(value) ||
    !Number.isSafeInteger(numerator) ||
    !Number.isSafeInteger(denominator)
  ) {
    throw new RangeError('mulDivHalfUp inputs must be safe integers');
  }
  if (denominator <= 0) {
    throw new RangeError('denominator must be a positive integer');
  }
  if (value < 0 || numerator < 0) {
    throw new RangeError('mulDivHalfUp currently expects non-negative values and numerators');
  }

  const product = value * numerator;
  if (!Number.isSafeInteger(product)) {
    throw new RangeError(`Integer overflow in mulDivHalfUp: ${value} * ${numerator}`);
  }

  const quotient = Math.floor(product / denominator);
  const remainder = product % denominator;
  return remainder * 2 >= denominator ? quotient + 1 : quotient;
}

/**
 * Natural row/number comparison for deterministic seat ordering and largest-remainder tie-breaks.
 */
export function compareSeatPosition(
  a: { rowLabel: string; seatNumber: number },
  b: { rowLabel: string; seatNumber: number },
): number {
  if (a.rowLabel !== b.rowLabel) {
    return a.rowLabel.localeCompare(b.rowLabel, 'en');
  }
  return a.seatNumber - b.seatNumber;
}
