import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { fetchEtsyPrices, PRICE_ACTOR } from "#scripts/etsy-import/prices.ts";

const answer = (items: unknown, status = 201): Response =>
  new Response(JSON.stringify(items), { status });

const optionsOf = (fetchFn: typeof fetch, ids = ["1", "2", "1", "3"]) => ({
  country: "GB",
  currency: "GBP",
  fetch: fetchFn,
  ids,
  token: "secret",
});

describe("Etsy price refresh", () => {
  test("reads buyer-facing prices and deduplicates the ids", async () => {
    // single-assignment-ignore: The fake captures the one request.
    let sent: { body?: string; url: string } | undefined;
    const fetchFn = (url: string | URL | Request, init?: RequestInit) => {
      sent = { body: String(init?.body), url: String(url) };
      return Promise.resolve(
        answer([
          {
            currency: "GBP",
            listingId: 1,
            price: 70,
            priceInclVat: 70,
          },
          { currency: "GBP", listingId: "2", price: 34.56 },
        ]),
      );
    };
    const prices = await fetchEtsyPrices(optionsOf(fetchFn as typeof fetch));

    expect([...prices]).toEqual([
      ["1", 7000],
      ["2", 3456],
    ]);
    expect(sent?.url).toBe(
      `https://api.apify.com/v2/acts/${PRICE_ACTOR}/run-sync-get-dataset-items?format=json`,
    );
    expect(JSON.parse(sent?.body ?? "{}")).toEqual({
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

  test("refuses a price in another currency", async () => {
    const fetchFn = () =>
      Promise.resolve(answer([{ currency: "USD", listingId: 1, price: 70 }]));
    await expect(
      fetchEtsyPrices(optionsOf(fetchFn as typeof fetch)),
    ).rejects.toThrow(/returned USD/);
  });

  test("refuses an answer that is not a price list", async () => {
    const fetchFn = () => Promise.resolve(answer({ prices: [] }));
    await expect(
      fetchEtsyPrices(optionsOf(fetchFn as typeof fetch)),
    ).rejects.toThrow(/not return a list/);
  });
});
