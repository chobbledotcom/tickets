import type { TaxPolicy } from "#shared/tax/types.ts";

/** Exact non-negative nearest-integer rounding, with a half rounded up. */
export const roundedRatio = (numerator: bigint, denominator: bigint): number =>
  Number((2n * numerator + denominator) / (2n * denominator));

/** These expectations do not call assessTax or planOfStart. */
export const expectedVat = (amount: number, policy: TaxPolicy): number => {
  if (policy.mode === "none") return 0;
  const rate = BigInt(policy.rateBasisPoints);
  return roundedRatio(BigInt(amount) * rate, 10000n + rate);
};
export const expectedCharge = (net: number, policy: TaxPolicy): number =>
  policy.mode === "add_to_total"
    ? net + roundedRatio(BigInt(net) * BigInt(policy.rateBasisPoints), 10000n)
    : net;
