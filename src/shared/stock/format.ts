// effects: pure
/** The limits of a stock location, and how a page shows a weight and a
 *  volume. */

import { laddered } from "#shared/format-units.ts";

/** The lengths and the volume limit that a location stores. */
export type LocationSpace = {
  readonly innerHeightMm: number | null;
  readonly innerLengthMm: number | null;
  readonly innerWidthMm: number | null;
  readonly maxVolumeCm3: number | null;
};

/** The volume that a location holds, in cubic centimetres. The stored limit
 *  wins. Without one, the three inner lengths give the volume, rounded down
 *  so the limit never promises space that is not there. Null means the
 *  location states no limit. */
export const volumeLimitCm3OrNull = (space: LocationSpace): number | null => {
  if (space.maxVolumeCm3 !== null) return space.maxVolumeCm3;
  const { innerHeightMm, innerLengthMm, innerWidthMm } = space;
  if (innerHeightMm === null || innerLengthMm === null || innerWidthMm === null)
    return null;
  return Math.floor((innerLengthMm * innerWidthMm * innerHeightMm) / 1000);
};

const number = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 });

/** An amount with at most two decimals, a space, and its unit. */
const spaced = (amount: number, unit: string): string =>
  `${number.format(amount)} ${unit}`;

/** A weight in grams, shown in grams or kilograms. */
export const formatWeightG = laddered([[1000, "kg"]], "g", spaced);

/** A volume in cubic centimetres, shown in cm³, litres, or m³. */
export const formatVolumeCm3 = laddered(
  [
    [1_000_000, "m³"],
    [1000, "L"],
  ],
  "cm³",
  spaced,
);

/** An area in square centimetres, shown in cm² or m². */
export const formatAreaCm2 = laddered([[10_000, "m²"]], "cm²", spaced);

/** Minimum identifying fields formatted together by {@link stockItemLabel}. */
export type StockItemLabel = {
  readonly name: string;
  readonly sku: string;
};

/** Format a stock item's SKU and name together for labels, choices, and lists. */
export const stockItemLabel = ({ name, sku }: StockItemLabel): string =>
  `${sku} — ${name}`;
