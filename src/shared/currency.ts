// effects: pure
/**
 * Currency formatting utilities.
 * Reads the active site currency from the loaded settings snapshot.
 */

import { settingsRead } from "#db/settings/read.ts";
import {
  currencyFormat,
  formatMinorUnits,
  minorUnitsIn,
} from "#shared/currency-format.ts";

/** Get the number of decimal places for a currency code */
export const getDecimalPlaces = (currencyCode: string): number =>
  currencyFormat(currencyCode).places;

/**
 * Format an amount in minor units (pence/cents) as a currency string.
 * For example, formatCurrency(1050) → "£10.50" (when the site currency is GBP).
 * A stored provider amount passes its own currency so the symbol and minor-unit
 * divisor describe that charge rather than today's site setting.
 */
export const formatCurrency = (
  minorUnits: number | string,
  currency: string = settingsRead.currency,
): string => formatMinorUnits(currency)(Number(minorUnits));

/** Format a signed change in minor units. Positive value is added, negative
 * value is removed, and zero has no misleading sign. */
export const formatSignedCurrency = (
  minorUnits: number,
  showPositive = true,
): string =>
  minorUnits === 0
    ? formatCurrency(0)
    : `${minorUnits < 0 ? "\u2212" : showPositive ? "+" : ""}${formatCurrency(
        Math.abs(minorUnits),
      )}`;

/**
 * Convert major units (decimal) to minor units (integer).
 * For example, toMinorUnits(10.50) → 1050 (for GBP).
 * `currency` defaults to the site currency. A caller converting a charge
 * taken in another currency passes that currency so the divisor matches it.
 */
export const toMinorUnits = (
  majorUnits: number,
  currency: string = settingsRead.currency,
): number => minorUnitsIn(currency)(majorUnits);

/**
 * Convert minor units to major units string for form display.
 * For example, toMajorUnits(1050) → "10.50" (for GBP).
 */
export const toMajorUnits = (minorUnits: number): string => {
  const { divisor, places } = currencyFormat(settingsRead.currency);
  return (minorUnits / divisor).toFixed(places);
};
