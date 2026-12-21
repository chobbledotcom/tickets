/** Exact non-negative nearest-integer rounding, with a half rounded up. */
export const roundedRatio = (numerator: bigint, denominator: bigint): number =>
  Number((2n * numerator + denominator) / (2n * denominator));

/** These expectations do not call assessTax or planOfStart. */
export const expectedVat = (amount: number, rate: number): number =>
  roundedRatio(BigInt(amount) * BigInt(rate), 10000n + BigInt(rate));
export const expectedCharge = (
  net: number,
  mode: string,
  rate: number,
): number =>
  mode === "add_to_total"
    ? net + roundedRatio(BigInt(net) * BigInt(rate), 10000n)
    : net;
