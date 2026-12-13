// effects: pure
import * as v from "valibot";
import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import { getDecimalPlaces } from "#shared/currency.ts";
import { moneySchema, nonNegativeMinorUnitsOr } from "./money-schema.ts";
import { parserFor } from "./parse.ts";

/**
 * Currency-aware money validation: a major-unit `"90.00"` becomes safe-integer
 * minor units, with the decimal places read from `settingsRead.currency` at parse
 * time. The pattern rebuilds inside each callback for that reason, so the
 * schemas stay constants.
 *
 * GBP REJECTS `1.005` and never rounds it to 101 pence. JPY REJECTS `1.23` and
 * never truncates it to 1. A blank is `null`, never a real `0`.
 */

const siteCurrency = (): string => settingsRead.currency;

const PositiveMoneySchema = v.pipe(
  moneySchema(false, siteCurrency),
  v.minValue(1),
);
const SignedMoneySchema = moneySchema(true, siteCurrency);

/**
 * Parse a strictly positive money amount into positive minor units. Returns
 * `null` if `raw` is empty, non-numeric, non-positive, non-finite, exceeds
 * currency decimals, or rounds outside safe integers. Use for amounts that
 * must be non-zero (service costs, ledger entries).
 */
export const parsePositiveMinorUnits = parserFor(PositiveMoneySchema);

/**
 * Parse a **required** non-negative money amount into minor units. Blank ⇒ `0`
 * (the field's real value — a free listing / zero-threshold modifier), any other
 * invalid input ⇒ `null`. Use where an explicit zero is meaningful and a blank
 * means zero.
 */
export const parseNonNegativeMinorUnits = nonNegativeMinorUnitsOr(
  0,
  siteCurrency,
);

/**
 * Parse an **optional** non-negative money amount into minor units. Blank ⇒
 * `null` (unset — NOT a real `0`), a present value is validated as non-negative,
 * and any invalid input ⇒ `null`. Use for override fields that distinguish "no
 * value" from "£0" (QR price override, custom day prices).
 */
export const parseOptionalMinorUnits = nonNegativeMinorUnitsOr(
  null,
  siteCurrency,
);

/**
 * Parse a **signed** money amount into minor units (negatives and zero allowed),
 * or `null` when empty or invalid. Use for owner-correction targets where the
 * figure can legitimately be negative (a modifier's net revenue).
 */
export const parseSignedMinorUnits = parserFor(SignedMoneySchema);

/**
 * True when a numeric amount in MAJOR units carries more decimal places than
 * the currency supports, which {@link toMinorUnits} rounds silently. The
 * string parsers above reject over-precise input up front. Use this when you
 * only have an already-parsed number, for example a modifier's `calc_value`.
 * `value` must be finite: `10.005` in GBP is over-precise, `10.01` is not.
 * `currency` defaults to the site's currency. Pass another currency to match
 * a foreign charge.
 */
export const exceedsCurrencyPrecision = (
  value: number,
  currency: string = settingsRead.currency,
): boolean => Number(value.toFixed(getDecimalPlaces(currency))) !== value;

/** Result of validating a public/QR price against a min/max bound. */
export type PriceResult =
  | { ok: true; price: number }
  | { ok: false; error: string };

/**
 * Validate and convert a raw price string (major units) to minor units against a
 * `[minPrice, maxPrice]` bound. A blank value is `0` when `minPrice` is 0
 * (pay-what-you-want with no input) and an error otherwise. A present value is
 * parsed currency-aware — a prefix (`"12abc"`), a comma group (`"1,000"`), or
 * more decimals than the currency allows is rejected rather than silently
 * coerced/rounded. Lives here (not currency.ts) so it can reuse the shared
 * non-negative parser without a currency ⇄ money import cycle.
 */
export const validatePrice = (
  raw: string,
  minPrice: number,
  maxPrice: number,
): PriceResult => {
  if (!raw) {
    return minPrice === 0
      ? { ok: true, price: 0 }
      : { error: t("fields.validation.price_required"), ok: false };
  }
  const priceMinor = parseNonNegativeMinorUnits(raw);
  if (priceMinor === null) {
    return { error: t("fields.validation.price_invalid"), ok: false };
  }
  if (priceMinor < minPrice) {
    return {
      error: t("fields.validation.price_at_least_min"),
      ok: false,
    };
  }
  if (priceMinor > maxPrice) {
    return { error: t("fields.validation.price_max"), ok: false };
  }
  return { ok: true, price: priceMinor };
};
