// effects: pure
/**
 * Currency facts that need no site settings. The server and the browser
 * parse and format money with these same rules.
 */

import { lazyRef } from "#fp";

export type CurrencyFormat = {
  code: string;
  divisor: number;
  formatter: Intl.NumberFormat;
  places: number;
};

const [getCachedCurrencyFormat, setCachedCurrencyFormat] =
  lazyRef<CurrencyFormat | null>(() => null);

/** The Intl facts of a currency: its decimal places and the formatter that
 * matches them. The last one is cached, because a site uses one currency. */
export const currencyFormat = (code: string): CurrencyFormat => {
  const cached = getCachedCurrencyFormat();
  if (cached?.code === code) return cached;
  const places = new Intl.NumberFormat("en", {
    currency: code,
    style: "currency",
  }).resolvedOptions().minimumFractionDigits;
  if (places === undefined) {
    throw new Error(`Intl omitted currency decimal places for ${code}`);
  }
  const format = {
    code,
    divisor: 10 ** places,
    formatter: new Intl.NumberFormat("en", {
      currency: code,
      style: "currency",
      trailingZeroDisplay: "stripIfInteger",
    }),
    places,
  };
  setCachedCurrencyFormat(format);
  return format;
};

/** Convert a major-unit amount to whole minor units of `code`. */
export const minorUnitsIn =
  (code: string) =>
  (majorUnits: number): number =>
    Math.round(majorUnits * currencyFormat(code).divisor);

/** Format minor units of `code` as a currency string, such as "£10.50". */
export const formatMinorUnits =
  (code: string) =>
  (minorUnits: number): string => {
    const { divisor, formatter } = currencyFormat(code);
    // A negative zero carries no meaning and formats with a minus sign.
    return formatter.format(minorUnits === 0 ? 0 : minorUnits / divisor);
  };
