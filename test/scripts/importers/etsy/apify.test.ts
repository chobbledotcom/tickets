import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { apifyRun } from "#scripts/importers/apify.ts";
import { scrapeEtsyShop } from "#scripts/importers/etsy/apify.ts";
import {
  answer,
  assertActorInput,
} from "#test/scripts/importers/transport-support.ts";
import { requestLines, stubFetch } from "#test-utils/fetch-stub.ts";

const shop = "https://www.etsy.com/shop/Example";
const token = "test-token";

const scrape = (apifyToken = token) =>
  scrapeEtsyShop({
    country: " gb ",
    fetch,
    maxItems: 40,
    shop: ` ${shop} `,
    token: apifyToken,
  });

const identified = (id: string) => answer({ data: { id } });
const finished = () => answer({ data: { status: "SUCCEEDED" } });

describe("Etsy listing discovery", () => {
  test("starts the UK shop scrape and reads the finished dataset", async () => {
    const rows = [{ id: "111", title: "Organic Face Cream" }];
    using requests = stubFetch(
      identified("run-1"),
      finished(),
      identified("dataset-1"),
      answer(rows),
    );

    expect(await scrape(` ${token}\n`)).toEqual(rows);
    expect(requestLines(requests)).toEqual([
      "POST https://api.apify.com/v2/acts/unfenced-group~etsy-scraper/runs",
      "GET https://api.apify.com/v2/actor-runs/run-1",
      "GET https://api.apify.com/v2/actor-runs/run-1/dataset",
      "GET https://api.apify.com/v2/datasets/dataset-1/items?clean=true",
    ]);
    assertActorInput(requests.calls[0]?.args[1], token, {
      fetchDetails: true,
      marketplace: "uk",
      maxItems: 40,
      startUrls: [{ url: shop }],
    });
    expect(
      requests.calls.map(({ args }) =>
        new Headers(args[1]?.headers).get("Authorization"),
      ),
    ).toEqual(Array.from({ length: 4 }, () => `Bearer ${token}`));
  });

  test("refuses a blank token before contacting Apify", async () => {
    using requests = stubFetch(new Error("Unexpected Apify request"));
    await expect(scrape(" ")).rejects.toThrow(
      "Set APIFY_TOKEN or APIFY_API_TOKEN, or pass --token-file.",
    );
    expect(requestLines(requests)).toEqual([]);
  });

  test("reports an HTTP refusal without the token or excess response text", async () => {
    const detail = "Rate limit exceeded. ".padEnd(300, "x");
    using _requests = stubFetch(
      new Response(`${detail}omitted`, { status: 429 }),
    );
    await expect(scrape()).rejects.toThrow(
      new Error(`Apify answered HTTP 429: ${detail}`),
    );
  });

  test("refuses a non-JSON success body", async () => {
    using _requests = stubFetch(new Response("<html>Not JSON</html>"));
    await expect(scrape()).rejects.toThrow(
      "Apify answered with text that is not JSON.",
    );
  });

  test("identifies a malformed run start answer", async () => {
    using requests = stubFetch(answer({ data: { id: 9 } }));
    await expect(scrape()).rejects.toThrow(
      "Apify run start answer is invalid.",
    );
    expect(requestLines(requests)).toEqual([
      "POST https://api.apify.com/v2/acts/unfenced-group~etsy-scraper/runs",
    ]);
  });

  test("refuses a completed run whose dataset does not contain a list", async () => {
    using _requests = stubFetch(
      identified("run-1"),
      finished(),
      identified("dataset-1"),
      answer({ items: [] }),
    );
    await expect(scrape()).rejects.toThrow(
      "The Apify dataset is not a list of items.",
    );
  });
});

describe("Apify polling", () => {
  test("stops at the polling deadline without reading an unfinished dataset", async () => {
    using requests = stubFetch(
      identified("run-1"),
      answer({ data: { status: "RUNNING" } }),
    );
    const clock = { milliseconds: 0 };
    using _now = stub(performance, "now", () => clock.milliseconds);

    await expect(
      apifyRun(
        {
          fetch,
          limits: { chargeUsd: 5, datasetRows: 1, timeoutSeconds: 1 },
          pollIntervalMs: 61_000,
          sleep: (milliseconds) => {
            // single-assignment-ignore: The fake clock advances during sleep.
            clock.milliseconds += milliseconds;
            return Promise.resolve();
          },
          token,
        },
        "test~actor",
        {},
      ),
    ).rejects.toThrow("Apify run run-1 did not finish before the timeout.");
    expect(requestLines(requests)).toEqual([
      "POST https://api.apify.com/v2/acts/test~actor/runs?maxTotalChargeUsd=5&timeout=1",
      "GET https://api.apify.com/v2/actor-runs/run-1",
    ]);
  });
});
