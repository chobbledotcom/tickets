import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  type ScrapeOptions,
  scrapeEtsyShop,
} from "#scripts/etsy-import/apify.ts";

const response = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status });

const optionsOf = (
  fetchFn: typeof fetch,
  overrides: Partial<ScrapeOptions> = {},
): ScrapeOptions => ({
  country: "GB",
  currency: "GBP",
  endPage: 1,
  fetch: fetchFn,
  maxItems: 1,
  shop: "https://www.etsy.com/shop/example",
  token: "secret",
  ...overrides,
});

const requests = (url: string, init?: RequestInit): RequestInit | undefined => {
  void url;
  return init;
};

const fetchOf = (answers: readonly (() => Response)[]) => {
  const calls: { init: RequestInit | undefined; url: string }[] = [];
  const fetch = (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ init: requests(String(url), init), url: String(url) }); // single-assignment-ignore: The fake records each request once.
    const answer = answers[calls.length - 1];
    if (answer === undefined) throw new Error("Unexpected Apify request");
    return Promise.resolve(answer());
  };
  return { calls, fetch: fetch as typeof fetch };
};

const successAnswers = () => [
  () => response({ data: { id: "run-1" } }),
  () => response({ data: { status: "RUNNING" } }),
  () => response({ data: { status: "SUCCEEDED" } }),
  () => response({ data: { id: "dataset-1" } }),
  () => response([{ id: "1" }]),
];

const runAnswers = (status: string) => [
  () => response({ data: { id: "run-1" } }),
  () => response({ data: { status } }),
];

describe("Etsy Apify scrape", () => {
  test("starts a run, waits, and reads its dataset", async () => {
    const fake = fetchOf(successAnswers());
    let slept = 0; // single-assignment-ignore: The fake counts each poll once.
    const rows = await scrapeEtsyShop(
      optionsOf(fake.fetch, {
        endPage: 2,
        maxItems: 40,
        pollIntervalMs: 1,
        shop: "https://www.etsy.com/shop/example",
        sleep: () => {
          slept += 1; // single-assignment-ignore: The fake counts each poll once.
          return Promise.resolve();
        },
      }),
    );
    expect(rows).toEqual([{ id: "1" }]);
    expect(slept).toBe(1);
    expect(fake.calls).toHaveLength(5);
    expect(fake.calls[0]?.url).toBe(
      "https://api.apify.com/v2/acts/MiEVd9O3R4Td5AbV9/runs",
    );
    expect(fake.calls[0]?.init?.headers).toEqual({
      Authorization: "Bearer secret",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(fake.calls[0]?.init?.body))).toEqual({
      endPage: 2,
      includeDescription: true,
      includeVariationPrices: true,
      maxItems: 40,
      proxy: {
        apifyProxyCountry: "GB",
        apifyProxyGroups: ["RESIDENTIAL"],
        useApifyProxy: true,
      },
      startUrls: ["https://www.etsy.com/shop/example?currency=GBP"],
    });
    expect(fake.calls[4]?.url).toBe(
      "https://api.apify.com/v2/datasets/dataset-1/items?clean=true",
    );
  });

  test("refuses a missing token before a request", async () => {
    const fake = fetchOf([]);
    await expect(
      scrapeEtsyShop(optionsOf(fake.fetch, { token: " " })),
    ).rejects.toThrow(/APIFY_TOKEN/);
    expect(fake.calls).toHaveLength(0);
  });

  test("refuses a failed run", async () => {
    const fake = fetchOf(runAnswers("FAILED"));
    await expect(scrapeEtsyShop(optionsOf(fake.fetch))).rejects.toThrow(
      /ended with FAILED/,
    );
  });

  test("refuses an HTTP failure without the token", async () => {
    const fake = fetchOf([() => new Response("Nope", { status: 500 })]);
    await expect(scrapeEtsyShop(optionsOf(fake.fetch))).rejects.toThrow(
      /HTTP 500: Nope/,
    );
  });

  test("refuses an answer that is not JSON", async () => {
    const fake = fetchOf([() => new Response("not json")]);
    await expect(scrapeEtsyShop(optionsOf(fake.fetch))).rejects.toThrow(
      /not JSON/,
    );
  });

  test("refuses an answer that is not the declared shape", async () => {
    const fake = fetchOf([() => response({ data: {} })]);
    await expect(scrapeEtsyShop(optionsOf(fake.fetch))).rejects.toThrow(
      /answer is invalid/,
    );
  });

  test("refuses a dataset that is not a list", async () => {
    const fake = fetchOf([
      ...runAnswers("SUCCEEDED"),
      () => response({ data: { id: "dataset-1" } }),
      () => response({ error: "not a list" }),
    ]);
    await expect(scrapeEtsyShop(optionsOf(fake.fetch))).rejects.toThrow(
      /not a list/,
    );
  });
});
