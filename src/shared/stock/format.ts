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

/** Volume in cm³ from three millimetre dimensions. Rounds with `round`
 *  (`Math.floor` for inner capacity, `Math.ceil` for outer item space). Null
 *  if any length is missing. */
export const boxVolumeCm3OrNull = (
  lengthMm: number | null,
  widthMm: number | null,
  heightMm: number | null,
  round: (value: number) => number,
): number | null =>
  lengthMm === null || widthMm === null || heightMm === null
    ? null
    : round((lengthMm * widthMm * heightMm) / 1000);

/** The volume that a location holds, in cubic centimetres. The stored limit
 *  wins. Without one, the three inner lengths give the volume, rounded down
 *  so the limit never promises space that is not there. Null means the
 *  location states no limit. */
export const volumeLimitCm3OrNull = (space: LocationSpace): number | null =>
  space.maxVolumeCm3 ??
  boxVolumeCm3OrNull(
    space.innerLengthMm,
    space.innerWidthMm,
    space.innerHeightMm,
    Math.floor,
  );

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
