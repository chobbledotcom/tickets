/** A remainder of at least half a unit adds one unit. Inputs are non-negative. */
export const roundedRatio = (numerator: bigint, denominator: bigint): bigint =>
  (2n * numerator + denominator) / (2n * denominator);
