// effects: pure
/** The limits of a stock location, and how a page shows a weight and a
 *  volume. */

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

/** One amount in a unit that holds `size` of the stored unit. */
const amountIn = (amount: number, size: number, name: string): string =>
  `${number.format(amount / size)} ${name}`;

/** A weight in grams, shown in grams or kilograms. */
export const formatWeightG = (grams: number): string =>
  grams >= 1000 ? amountIn(grams, 1000, "kg") : amountIn(grams, 1, "g");

/** A volume in cubic centimetres, shown in cm³, litres, or m³. */
export const formatVolumeCm3 = (cm3: number): string => {
  if (cm3 >= 1_000_000) return amountIn(cm3, 1_000_000, "m³");
  return cm3 >= 1000 ? amountIn(cm3, 1000, "L") : amountIn(cm3, 1, "cm³");
};
