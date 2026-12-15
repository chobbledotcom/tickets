// effects: pure
/**
 * The money parse rules, free of site settings. A caller supplies the
 * currency, so the server and the browser parse an amount the same way.
 */

import * as v from "valibot";
import { currencyFormat, minorUnitsIn } from "#shared/currency-format.ts";
import { parseOrNull } from "./parse.ts";
import { RequiredTextSchema } from "./string.ts";

/** Gives the currency code at parse time, so a schema built once follows a
 * later change of the site currency. */
export type CurrencyOf = () => string;

/** Decimal-string pattern for a currency: `\d+` with up to its number of
 *  fractional digits (none for a zero-decimal currency). The signed form also
 *  allows a leading `-`. */
const currencyDecimalPattern = (signed: boolean, code: string): RegExp => {
  const { places } = currencyFormat(code);
  const sign = signed ? "-?" : "";
  const frac = places === 0 ? "" : `(?:\\.\\d{1,${places}})?`;
  return new RegExp(`^${sign}\\d+${frac}$`);
};

/** Core money pipeline up to the safe-integer minor-unit value (no bound). */
export const moneySchema = (signed: boolean, currencyOf: CurrencyOf) =>
  v.pipe(
    RequiredTextSchema,
    v.check((amount: string) =>
      currencyDecimalPattern(signed, currencyOf()).test(amount),
    ),
    v.transform(Number),
    v.finite(),
    v.transform((major: number) => minorUnitsIn(currencyOf())(major)),
    v.safeInteger(),
  );

/**
 * A non-negative money parser. The caller chooses the result for a blank
 * input: a required field reads blank as a real `0`, and an optional field
 * reads it as unset (`null`). A present value must be non-negative either way,
 * and any invalid input is `null`.
 */
export const nonNegativeMinorUnitsOr = (
  whenBlank: number | null,
  currencyOf: CurrencyOf,
): ((raw: string) => number | null) => {
  const schema = v.pipe(moneySchema(false, currencyOf), v.minValue(0));
  return (raw) => (raw.trim() === "" ? whenBlank : parseOrNull(schema, raw));
};
