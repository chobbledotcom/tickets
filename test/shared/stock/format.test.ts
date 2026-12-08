import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  formatVolumeCm3,
  formatWeightG,
  volumeLimitCm3OrNull,
} from "#shared/stock/format.ts";

const space = (
  innerLengthMm: number | null,
  innerWidthMm: number | null,
  innerHeightMm: number | null,
  maxVolumeCm3: number | null = null,
) => ({ innerHeightMm, innerLengthMm, innerWidthMm, maxVolumeCm3 });

describe("the volume limit of a stock location", () => {
  it("is the stored limit when the location has one", () => {
    expect(volumeLimitCm3OrNull(space(100, 100, 100, 250))).toBe(250);
    expect(volumeLimitCm3OrNull(space(100, 100, 100, 0))).toBe(0);
  });

  it("comes from the three inner lengths, rounded down", () => {
    expect(volumeLimitCm3OrNull(space(100, 200, 300))).toBe(6000);
    expect(volumeLimitCm3OrNull(space(11, 11, 11))).toBe(1);
  });

  it("is null when one inner length is absent", () => {
    expect(
      [space(null, 2, 3), space(1, null, 3), space(1, 2, null)].map(
        volumeLimitCm3OrNull,
      ),
    ).toEqual([null, null, null]);
  });
});

describe("stock amounts as a page shows them", () => {
  it("shows a weight in grams below one kilogram", () => {
    expect([0, 999, 1000, 1250, 2_500_000].map(formatWeightG)).toEqual([
      "0 g",
      "999 g",
      "1 kg",
      "1.25 kg",
      "2,500 kg",
    ]);
  });

  it("shows a volume in cm³, litres, or m³", () => {
    expect(
      [999, 1000, 1500, 999_999, 1_000_000, 2_345_678].map(formatVolumeCm3),
    ).toEqual(["999 cm³", "1 L", "1.5 L", "1,000 L", "1 m³", "2.35 m³"]);
  });
});
