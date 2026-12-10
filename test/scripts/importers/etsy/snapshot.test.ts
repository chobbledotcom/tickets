import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  currencyFromText,
  normalizeActorRows,
  parsePrice,
  parseSnapshotText,
  snapshotText,
} from "#scripts/importers/etsy/snapshot.ts";

const actorRow = (overrides: Record<string, unknown> = {}) => ({
  category: "Spa Kits & Gifts",
  categoryPath: "bath_and_beauty.spa_and_relaxation.spa_kits_and_gifts",
  currency: "USD",
  description: "Soft skin\n\nCalm mind",
  id: "4593816336",
  images: ["https://i.etsystatic.com/1.jpg"],
  listingReviewCount: 1171,
  price: 50,
  renewedAt: "2026-11-04T00:00:00.000Z",
  salePrice: null,
  sectionName: "Skin Care",
  shopCurrency: "GBP",
  shopPrice: 61.65,
  title: "Winter Calm Spa Box | Handmade Bath Salts",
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
  it("normalises a shop actor row", () => {
    expect(normalizeActorRows([actorRow()])).toEqual([
      {
        categoryPath: ["Bath & Beauty", "Spa & Relaxation", "Spa Kits & Gifts"],
        description: "Soft skin\n\nCalm mind",
        id: "4593816336",
        images: ["https://i.etsystatic.com/1.jpg"],
        listedOn: "2026-11-04T00:00:00.000Z",
        price: { amount: 61.65, currency: "GBP" },
        reviewCount: 1171,
        salePrice: null,
        shopSections: ["Skin Care"],
        title: "Winter Calm Spa Box | Handmade Bath Salts",
        url: "https://www.etsy.com/listing/4593816336",
      },
    ]);
  });

  it("keeps the last copy of a repeated Etsy id", () => {
    const rows = normalizeActorRows([
      actorRow({ title: "First" }),
      actorRow({ title: "Second" }),
    ]);
    expect(rows.map((row) => row.title)).toEqual(["Second"]);
  });

  it("refuses a row without a whole listing id", () => {
    expect(refusesRows([{ title: "No id" }])).toContain("invalid");
    expect(refusesRows([{ id: "abc", title: "Bad id" }])).toContain(
      "whole listing id",
    );
  });

  it("refuses a malformed dataset", () => {
    expect(refusesRows({ items: [] })).toContain("list of items");
  });

  it("reads the price currency from a symbol or code", () => {
    expect(
      ["US$12.00", "C$12.00", "EUR 12.00", "12.00"].map(currencyFromText),
    ).toEqual(["USD", "CAD", "EUR", null]);
  });

  it("reads a numeric id and drops a bad review count", () => {
    expect(
      normalizeActorRows([actorRow({ id: 123, listingReviewCount: -1 })])[0],
    ).toMatchObject({ id: "123", reviewCount: null });
    expect(
      normalizeActorRows([actorRow({ listingReviewCount: "many" })])[0],
    ).toMatchObject({ reviewCount: null });
    expect(
      normalizeActorRows([actorRow({ listingReviewCount: 1.5 })])[0],
    ).toMatchObject({ reviewCount: null });
  });

  it("reads the category path from the dotted slug and the leaf", () => {
    expect(normalizeActorRows([actorRow()])[0]?.categoryPath).toEqual([
      "Bath & Beauty",
      "Spa & Relaxation",
      "Spa Kits & Gifts",
    ]);
    expect(
      normalizeActorRows([
        actorRow({ categoryPath: ["Bath & Beauty", "Skincare"] }),
      ])[0]?.categoryPath,
    ).toEqual(["Bath & Beauty", "Skincare"]);
    expect(
      normalizeActorRows([
        actorRow({ category: "Gifts", categoryPath: null }),
      ])[0]?.categoryPath,
    ).toEqual(["Gifts"]);
    expect(
      normalizeActorRows([
        actorRow({ category: "Bath & Beauty < Gifts", categoryPath: null }),
      ])[0]?.categoryPath,
    ).toEqual(["Bath & Beauty", "Gifts"]);
    expect(
      normalizeActorRows([actorRow({ category: null, categoryPath: null })])[0]
        ?.categoryPath,
    ).toEqual([]);
  });

  it("reads the shop section and leaves a blank one out", () => {
    expect(
      normalizeActorRows([actorRow({ sectionName: "Christmas Gifts" })])[0]
        ?.shopSections,
    ).toEqual(["Christmas Gifts"]);
    expect(
      normalizeActorRows([actorRow({ sectionName: " " })])[0]?.shopSections,
    ).toEqual([]);
  });

  it("uses the shop price before the buyer-facing price", () => {
    expect(
      normalizeActorRows([
        actorRow({
          currency: "USD",
          price: 50,
          shopCurrency: "GBP",
          shopPrice: 61.65,
        }),
      ])[0]?.price,
    ).toEqual({ amount: 61.65, currency: "GBP" });
    expect(
      normalizeActorRows([
        actorRow({
          currency: "EUR",
          price: 50,
          shopCurrency: null,
          shopPrice: null,
        }),
      ])[0]?.price,
    ).toEqual({ amount: 50, currency: "EUR" });
  });

  it("keeps a sale price only in the shop price's currency", () => {
    expect(
      normalizeActorRows([
        actorRow({
          currency: "GBP",
          price: 50,
          salePrice: 40,
          shopCurrency: "GBP",
          shopPrice: 61.65,
        }),
      ])[0]?.salePrice,
    ).toEqual({ amount: 40, currency: "GBP" });
    expect(
      normalizeActorRows([
        actorRow({
          currency: "USD",
          price: 50,
          salePrice: 40,
          shopCurrency: "GBP",
          shopPrice: 61.65,
        }),
      ])[0]?.salePrice,
    ).toBeNull();
  });

  it("uses plain description and defaults for missing fields", () => {
    expect(
      normalizeActorRows([
        {
          description: "Plain words",
          descriptionText: "Ignored",
          id: "1",
          price: 5,
        },
      ])[0],
    ).toMatchObject({
      description: "Plain words",
      images: [],
      listedOn: null,
      price: { amount: 5, currency: null },
      shopSections: [],
      title: "",
      url: null,
    });
    expect(
      normalizeActorRows([{ description: "", id: "1" }])[0]?.description,
    ).toBe("");
  });

  it("reads a price and drops a bad one", () => {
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

  it("round-trips a snapshot", () => {
    const rows = normalizeActorRows([actorRow()]);
    expect(parseSnapshotText(snapshotText(rows))).toEqual(rows);
  });

  it("refuses a malformed snapshot and a duplicate row", () => {
    expect(refusesSnapshot("not json")).toContain("valid JSON");
    expect(refusesSnapshot('{"version":4,"rows":[]}')).toContain(
      "snapshot is invalid",
    );
    expect(refusesSnapshot('{"version":3,"rows":[{"id":"1"}]}')).toContain(
      "snapshot is invalid",
    );
    const rows = normalizeActorRows([actorRow()]);
    expect(
      refusesSnapshot(JSON.stringify({ rows: [rows[0], rows[0]], version: 3 })),
    ).toContain("more than once");
  });
});
