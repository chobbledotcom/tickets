import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import {
  fetchEtsyPrices,
  PRICE_ACTOR,
  refreshPrices,
} from "#scripts/importers/etsy/prices.ts";
import {
  answer,
  captureAnswer,
  scriptedTransport,
} from "#test/scripts/importers/transport-support.ts";
import {
  existingState,
  linkRow,
  listingRow,
  siteRoutes,
} from "./import-support.ts";

const optionsOf = (fetchFn: typeof fetch, ids = ["1", "2", "1", "3"]) => ({
  country: "GB",
  currency: "GBP",
  fetch: fetchFn,
  ids,
  token: "secret",
});

describe("Etsy price refresh", () => {
  test("reads buyer-facing prices and deduplicates the ids", async () => {
    const { fetch: fetchFn, sent } = captureAnswer([
      {
        currency: "GBP",
        listingId: 1,
        price: 70,
        priceInclVat: 70,
      },
      { currency: "GBP", listingId: "2", price: 34.56 },
    ]);
    const prices = await fetchEtsyPrices(optionsOf(fetchFn));

    expect([...prices]).toEqual([
      ["1", 7000],
      ["2", 3456],
    ]);
    expect(sent()?.url).toBe(
      `https://api.apify.com/v2/acts/${PRICE_ACTOR}/run-sync-get-dataset-items?format=json`,
    );
    expect(JSON.parse(sent()?.body ?? "{}")).toEqual({
      country: "GB",
      currency: "GBP",
      includeDescription: false,
      includeVariations: false,
      listingIds: ["1", "2", "3"],
      maxItems: 3,
    });
  });

  test("returns an empty map without an id", async () => {
    const fetchFn = () => {
      throw new Error("Unexpected request");
    };
    expect(
      await fetchEtsyPrices(optionsOf(fetchFn as typeof fetch, [])),
    ).toEqual(new Map());
  });

  test("writes the GBP quote and reports wrong-currency and missing quotes", async () => {
    const site = existingState({
      links: [linkRow("1", 9), linkRow("2", 10), linkRow("3", 11)],
      listings: [
        listingRow(9, "Organic Face Cream"),
        listingRow(10, "Sold-out Face Oil"),
        listingRow(11, "Unquoted Face Serum"),
      ],
    });
    const { calls, transport } = scriptedTransport(siteRoutes(site));
    const { fetch } = captureAnswer([
      { currency: "USD", isSoldOut: true, listingId: 2, price: 70 },
      { currency: "GBP", listingId: 1, price: 50, priceInclVat: 60 },
    ]);
    using logs = stub(console, "log");

    const status = await refreshPrices(
      {
        command: "prices",
        country: "GB",
        currency: null,
        plan: false,
        tokenFile: null,
      },
      { fetch, token: "secret", transport },
    );

    expect(status).toBe(1);
    expect(calls.filter(({ method }) => method !== "GET")).toEqual([
      {
        body: { unit_price: 6000 },
        method: "PUT",
        path: "/api/admin/listings/9",
      },
    ]);
    expect(logs.calls).toHaveLength(1);
    expect(JSON.parse(String(logs.calls[0]?.args[0]))).toEqual({
      country: "GB",
      currency: "GBP",
      plan: false,
      rows: [
        { etsyId: "1", listingId: 9, unit_price: 6000 },
        {
          error: "The price actor returned USD for 2, not GBP.",
          etsyId: "2",
          listingId: 10,
        },
        {
          error: "The price actor returned no price.",
          etsyId: "3",
          listingId: 11,
        },
      ],
      summary: { missing: 2, priced: 1 },
    });
  });

  test("refuses an answer that is not a price list", async () => {
    const fetchFn = () => Promise.resolve(answer({ prices: [] }));
    await expect(
      fetchEtsyPrices(optionsOf(fetchFn as typeof fetch)),
    ).rejects.toThrow(/not return a list/);
  });

  test("refuses a malformed price row", async () => {
    const fetchFn = () => Promise.resolve(answer([{ currency: "GBP" }]));
    await expect(
      fetchEtsyPrices(optionsOf(fetchFn as typeof fetch)),
    ).rejects.toThrow(/not return a list/);
  });
});
