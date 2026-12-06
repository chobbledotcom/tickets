import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  orderedSelectionKeys,
  parseSelectedListingIds,
  parseSelectedPackageIds,
  SELECT_PREFIX,
  selectedListingQuantities,
  selectedStartDate,
} from "#shared/order-select.ts";

describe("parseSelectedListingIds", () => {
  it("extracts selected listing ids in ascending order", () => {
    const params = new URLSearchParams(
      "select_8=1&select_3=1&start_date=2026-01-01",
    );
    expect(parseSelectedListingIds(params)).toEqual([3, 8]);
  });

  it("ignores values other than 1", () => {
    const params = new URLSearchParams("select_3=0&select_4=yes&select_5=1");
    expect(parseSelectedListingIds(params)).toEqual([5]);
  });

  it("ignores non-numeric, partly-numeric and non-positive ids", () => {
    const params = new URLSearchParams(
      `${SELECT_PREFIX}abc=1&${SELECT_PREFIX}0=1&${SELECT_PREFIX}-2=1&${SELECT_PREFIX}5abc=1&${SELECT_PREFIX}6=1`,
    );
    // "5abc" is rejected outright — strict id parsing, not lenient parseInt.
    expect(parseSelectedListingIds(params)).toEqual([6]);
  });

  it("de-duplicates repeated ids", () => {
    const params = new URLSearchParams("select_7=1&select_7=1");
    expect(parseSelectedListingIds(params)).toEqual([7]);
  });

  it("returns an empty array when nothing is selected", () => {
    expect(parseSelectedListingIds(new URLSearchParams("foo=bar"))).toEqual([]);
  });

  it("never reads a package selection as a listing id", () => {
    const params = new URLSearchParams("select_package_7=1&select_3=1");
    expect(parseSelectedListingIds(params)).toEqual([3]);
  });
});

describe("parseSelectedPackageIds", () => {
  it("extracts selected package group ids, ignoring listing selections", () => {
    const params = new URLSearchParams(
      "select_package_9=1&select_package_2=1&select_5=1&select_package_0=1",
    );
    expect(parseSelectedPackageIds(params)).toEqual([2, 9]);
  });
});

describe("orderedSelectionKeys", () => {
  it("orders selected keys by the order field, appending the rest", () => {
    const params = new URLSearchParams(
      "select_3=1&select_8=1&select_package_7=1&order=package:7,listing:8",
    );
    expect(orderedSelectionKeys(params)).toEqual([
      "package:7",
      "listing:8",
      "listing:3",
    ]);
  });

  it("a tampered order value can neither add nor keep an unselected key", () => {
    const params = new URLSearchParams(
      "select_3=1&order=listing:99,listing:3,listing:3",
    );
    expect(orderedSelectionKeys(params)).toEqual(["listing:3"]);
  });

  it("falls back to id order without an order field", () => {
    const params = new URLSearchParams(
      "select_8=1&select_3=1&select_package_7=1",
    );
    expect(orderedSelectionKeys(params)).toEqual([
      "listing:3",
      "listing:8",
      "package:7",
    ]);
  });
});

describe("selectedListingQuantities", () => {
  it("maps every selected listing to the default admin-create quantity", () => {
    const params = new URLSearchParams("select_8=1&select_3=1");
    expect([...selectedListingQuantities(params)]).toEqual([
      [3, 1],
      [8, 1],
    ]);
  });
});

describe("selectedStartDate", () => {
  it("returns the selected ISO date", () => {
    const params = new URLSearchParams("start_date=2026-07-01");
    expect(selectedStartDate(params)).toBe("2026-07-01");
  });

  it("returns blank for missing or invalid dates", () => {
    expect(selectedStartDate(new URLSearchParams())).toBe("");
    expect(selectedStartDate(new URLSearchParams("start_date=tomorrow"))).toBe(
      "",
    );
  });
});
