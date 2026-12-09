// effects: pure
import * as v from "valibot";
import { sumByKey } from "#fp";
import { largestRemainderAllocation } from "#shared/largest-remainder.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  type TaxAssessment,
  type TaxBasis,
  type TaxBasisInput,
  TaxBasisSchema,
  type TaxPolicy,
  TaxPolicySchema,
} from "#shared/tax/types.ts";
import { integerAtLeast } from "#shared/validation/number.ts";

/** The basis lines for the gross amounts keyed by listing: one line each. */
export const taxBasisLines = (
  grossByListing: ReadonlyMap<number, number>,
): TaxBasis["lines"] =>
  [...grossByListing].map(([listingId, gross]) => ({ gross, listingId }));

const MinorUnitsSchema = integerAtLeast(0);
const minorUnits = (value: bigint): number =>
  v.parse(MinorUnitsSchema, Number(value));
const sum = (amounts: readonly number[]): bigint =>
  amounts.reduce((total, amount) => total + BigInt(amount), 0n);
/** The nearest whole minor unit of a non-negative share. Half units round up.
 * Callers supply non-negative safe integers and a positive denominator. */
export const roundedRatio = (
  amount: number,
  numerator: number,
  denominator: bigint,
): number =>
  minorUnits(
    (BigInt(amount) * BigInt(numerator) * 2n + denominator) /
      (denominator * 2n),
  );

/** The fixed basis holds the priced lines, the modifiers and the taxable
 * charges. It excludes booking fees, payments and write-offs. */
export const assessTax = (
  input: TaxBasisInput,
  policy: TaxPolicy,
): TaxAssessment => {
  const basis: TaxBasis = v.parse(TaxBasisSchema, input);
  v.parse(TaxPolicySchema, policy);
  const taxableTotal = minorUnits(
    sum(basis.lines.map((line) => line.gross)) +
      sum(basis.charges.map((charge) => charge.gross)) +
      sum(basis.modifiers.map((modifier) => modifier.delta)),
  );
  const taxAmount =
    policy.mode === "none"
      ? 0
      : roundedRatio(
          taxableTotal,
          policy.rateBasisPoints,
          policy.mode === "add_to_total"
            ? 10000n
            : 10000n + BigInt(policy.rateBasisPoints),
        );
  const included = policy.mode === "calculate_from_total";
  const weights = [
    ...basis.lines.map((line) => line.gross),
    ...basis.charges.map((charge) => charge.gross),
    ...basis.modifiers.map((modifier) => Math.max(0, modifier.delta)),
  ];
  const shares = largestRemainderAllocation(weights, included ? taxAmount : 0);
  const chargeStart = basis.lines.length;
  const modifierStart = chargeStart + basis.charges.length;
  const shareAt = (index: number): number =>
    requireValue(shares[index], `Missing tax share at ${index}`);
  return {
    basis,
    charges: basis.charges.map((charge, index) => ({
      gross: charge.gross - shareAt(chargeStart + index),
    })),
    lines: basis.lines.map((line, index) => ({
      ...line,
      gross: line.gross - shareAt(index),
    })),
    modifiers: basis.modifiers.map((modifier, index) => ({
      ...modifier,
      delta:
        modifier.delta > 0
          ? modifier.delta - shareAt(modifierStart + index)
          : modifier.delta,
    })),
    policy,
    taxAmount,
    taxableTotal,
    total: minorUnits(
      BigInt(taxableTotal) +
        BigInt(policy.mode === "add_to_total" ? taxAmount : 0),
    ),
  };
};

/** A gross amount that one listing sold, before tax. */
export type ListingGross = { gross: number; listingId: number };

/** The tax on listing gross amounts and taxable one-off charges, with no
 * modifiers. Amounts for one listing are summed first. The server and the
 * running total in the browser both price a manual add with it. */
export const assessListingGross = (
  lines: readonly ListingGross[],
  policy: TaxPolicy,
  charges: readonly number[] = [],
): TaxAssessment =>
  assessTax(
    {
      charges: charges.map((gross) => ({ gross })),
      lines: taxBasisLines(
        sumByKey(
          (line: ListingGross) => line.listingId,
          (line: ListingGross) => line.gross,
        )(lines),
      ),
      modifiers: [],
    },
    policy,
  );
