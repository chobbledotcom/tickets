// effects: pure
/** Pure parse/serialize helpers for the stored tax policy setting. */

import * as v from "valibot";
import { NO_TAX, type TaxPolicy, TaxPolicySchema } from "#shared/tax/types.ts";

/** Missing legacy settings mean No tax. Corrupt stored policies must not hide. */
export const parseTaxPolicy = (stored: string): TaxPolicy =>
  stored === "" ? NO_TAX : v.parse(TaxPolicySchema, JSON.parse(stored));

/** Keep the stored object independent of callers' property order. */
export const serializeTaxPolicy = (policy: TaxPolicy): string => {
  const valid = v.parse(TaxPolicySchema, policy);
  return JSON.stringify(
    valid.mode === "none"
      ? NO_TAX
      : {
          mode: valid.mode,
          rateBasisPoints: valid.rateBasisPoints,
        },
  );
};
