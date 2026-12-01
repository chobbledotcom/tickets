import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  currencyFromText,
  htmlToText,
  normalizeActorRows,
  parsePrice,
  parseSnapshotText,
  snapshotText,
} from "#scripts/etsy-import/snapshot.ts";

const actorRow = (overrides: Record<string, unknown> = {}) => ({
  descriptionHTML: "<p>Soft skin</p><p>Calm mind</p>",
  id: "4593816336",
  images: ["https://i.etsystatic.com/1.jpg"],
  listedOn: "Nov 4, 2026",
  name: "Winter Calm Spa Box | Handmade Bath Salts",
  numberOfReviews: 1171,
  "Original Price": "Now£61.65",
  Price: "£50.00",
  url: "https://www.etsy.com/listing/4593816336",
  ...overrides,
});

const refusalOf = (run: () => void): string => {
  try {
    run();
    return "";
  } catch (error) {
    return String(error);
  }
};

const refusesRows = (rows: unknown): string =>
  refusalOf(() => normalizeActorRows(rows));

const refusesSnapshot = (text: string): string =>
  refusalOf(() => parseSnapshotText(text));

describe("Etsy snapshot", () => {
  test("normalises an actor row", () => {
    expect(normalizeActorRows([actorRow()])).toEqual([
      {
        description: "Soft skin\n\nCalm mind",
        id: "4593816336",
        images: ["https://i.etsystatic.com/1.jpg"],
        listedOn: "Nov 4, 2026",
        price: { amount: 61.65, currency: "GBP" },
        reviewCount: 1171,
        salePrice: { amount: 50, currency: "GBP" },
        title: "Winter Calm Spa Box | Handmade Bath Salts",
        url: "https://www.etsy.com/listing/4593816336",
      },
    ]);
  });

  test("keeps the last copy of a repeated Etsy id", () => {
    const rows = normalizeActorRows([
      actorRow({ name: "First" }),
      actorRow({ name: "Second" }),
    ]);
    expect(rows.map((row) => row.title)).toEqual(["Second"]);
  });

  test("refuses a row without a whole listing id", () => {
    expect(refusesRows([{ name: "No id" }])).toContain("invalid");
    expect(refusesRows([{ id: "abc", name: "Bad id" }])).toContain(
      "whole listing id",
    );
  });

  test("refuses a malformed dataset", () => {
    expect(refusesRows({ items: [] })).toContain("list of items");
  });

  test("reads the price currency from a symbol or code", () => {
    expect(
      ["US$12.00", "C$12.00", "EUR 12.00", "12.00"].map(currencyFromText),
    ).toEqual(["USD", "CAD", "EUR", null]);
  });

  test("reads a numeric id and drops a bad review count", () => {
    expect(
      normalizeActorRows([actorRow({ id: 123, numberOfReviews: -1 })])[0],
    ).toMatchObject({ id: "123", reviewCount: null });
    expect(
      normalizeActorRows([actorRow({ numberOfReviews: "many" })])[0],
    ).toMatchObject({ reviewCount: null });
    expect(
      normalizeActorRows([actorRow({ numberOfReviews: 1.5 })])[0],
    ).toMatchObject({ reviewCount: null });
  });

  test("uses plain description and defaults for missing fields", () => {
    expect(
      normalizeActorRows([
        { description: "Plain words", id: "1", Price: "£5.00" },
      ])[0],
    ).toMatchObject({
      description: "Plain words",
      images: [],
      listedOn: null,
      price: { amount: 5, currency: "GBP" },
      title: "",
      url: null,
    });
  });

  test("reads a price and drops a bad one", () => {
    expect(parsePrice("Now£1,234.50")).toEqual({
      amount: 1234.5,
      currency: "GBP",
    });
    expect(parsePrice(12.5)).toEqual({ amount: 12.5, currency: null });
    expect(parsePrice("free")).toBeNull();
    expect(parsePrice(-1)).toBeNull();
    expect(parsePrice({ amount: 1 })).toBeNull();
    expect(parsePrice("9".repeat(400))).toBeNull();
  });

  test("turns description HTML into text", () => {
    expect(
      htmlToText("<p>One &amp; two</p><ul><li>Three</li></ul><br>Four"),
    ).toBe("One & two\n\n\u2022 Three\n\nFour");
  });

  test("round-trips a snapshot", () => {
    const rows = normalizeActorRows([actorRow()]);
    expect(parseSnapshotText(snapshotText(rows))).toEqual(rows);
  });

  test("refuses a malformed snapshot and a duplicate row", () => {
    expect(refusesSnapshot("not json")).toContain("valid JSON");
    expect(refusesSnapshot('{"version":2,"rows":[]}')).toContain(
      "snapshot is invalid",
    );
    expect(refusesSnapshot('{"version":1,"rows":[{"id":"1"}]}')).toContain(
      "snapshot is invalid",
    );
    const rows = normalizeActorRows([actorRow()]);
    expect(
      refusesSnapshot(JSON.stringify({ rows: [rows[0], rows[0]], version: 1 })),
    ).toContain("more than once");
  });
});
