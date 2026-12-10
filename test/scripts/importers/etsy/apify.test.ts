import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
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

const scrape = () =>
  scrapeEtsyShop({
    country: " gb ",
    fetch,
    maxItems: 40,
    shop: ` ${shop} `,
    token,
  });

/** The four answers one successful asynchronous run reads. */
const succeededRun = (rows: unknown[]) =>
  stubFetch(
    answer({ data: { id: "run-1" } }),
    answer({ data: { status: "SUCCEEDED" } }),
    answer({ data: { id: "dataset-1" } }),
    answer(rows),
  );

describe("Etsy listing discovery", () => {
  it("runs the shop actor and reads every listing", async () => {
    const rows = [{ id: "111", title: "Organic Face Cream" }];
    using requests = stubFetch(answer(rows));

    expect(await scrape()).toEqual(rows);
    expect(requestLines(requests)).toEqual([
      "POST https://api.apify.com/v2/acts/epicscrapers~etsy-shop-scraper/run-sync-get-dataset-items?format=json",
    ]);
    assertActorInput(requests.calls[0]?.args[1], token, {
      includeListingDetails: true,
      maxResultsPerShop: 40,
      mode: "listings",
      proxyConfiguration: { countryCode: "GB" },
      shops: [shop],
    });
  });

  it("reports an HTTP refusal without the token or excess response text", async () => {
    const detail = "Rate limit exceeded. ".padEnd(300, "x");
    using _requests = stubFetch(
      new Response(`${detail}omitted`, { status: 429 }),
    );
    await expect(scrape()).rejects.toThrow(
      new Error(`Apify answered HTTP 429: ${detail}`),
    );
  });

  it("refuses a non-JSON success body", async () => {
    using _requests = stubFetch(new Response("<html>Not JSON</html>"));
    await expect(scrape()).rejects.toThrow(
      "Apify answered with text that is not JSON.",
    );
  });

  it("refuses a dataset that does not contain a list", async () => {
    using _requests = stubFetch(answer({ items: [] }));
    await expect(scrape()).rejects.toThrow(
      "The Etsy shop actor did not return a list of listings.",
    );
  });
});

describe("Apify polling", () => {
  it("starts a run, waits for it, and reads its dataset", async () => {
    const rows = [{ id: "111", title: "Organic Face Cream" }];
    using requests = succeededRun(rows);

    expect(await apifyRun({ fetch, token }, "test~actor", {})).toEqual(rows);
    expect(requestLines(requests)).toEqual([
      "POST https://api.apify.com/v2/acts/test~actor/runs",
      "GET https://api.apify.com/v2/actor-runs/run-1",
      "GET https://api.apify.com/v2/actor-runs/run-1/dataset",
      "GET https://api.apify.com/v2/datasets/dataset-1/items?clean=true",
    ]);
  });

  it("refuses a malformed run start answer", async () => {
    using _requests = stubFetch(answer({ data: { id: 9 } }));
    await expect(apifyRun({ fetch, token }, "test~actor", {})).rejects.toThrow(
      "Apify run start answer is invalid.",
    );
  });

  it("refuses a completed run whose dataset is not a list", async () => {
    using _requests = stubFetch(
      answer({ data: { id: "run-1" } }),
      answer({ data: { status: "SUCCEEDED" } }),
      answer({ data: { id: "dataset-1" } }),
      answer({ items: [] }),
    );
    await expect(apifyRun({ fetch, token }, "test~actor", {})).rejects.toThrow(
      "The Apify dataset is not a list of items.",
    );
  });

  it("uses the trimmed token and applies the dataset row limit", async () => {
    const rows = [{ id: "111", title: "Organic Face Cream" }];
    using requests = succeededRun(rows);

    expect(
      await apifyRun(
        {
          fetch,
          limits: { chargeUsd: 5, datasetRows: 1, timeoutSeconds: 60 },
          token: ` ${token} `,
        },
        "test~actor",
        {},
      ),
    ).toEqual(rows);
    expect(requestLines(requests)).toEqual([
      "POST https://api.apify.com/v2/acts/test~actor/runs?maxTotalChargeUsd=5&timeout=60",
      "GET https://api.apify.com/v2/actor-runs/run-1",
      "GET https://api.apify.com/v2/actor-runs/run-1/dataset",
      "GET https://api.apify.com/v2/datasets/dataset-1/items?clean=true&limit=1",
    ]);
  });

  it("stops at the polling deadline without reading an unfinished dataset", async () => {
    using requests = stubFetch(
      answer({ data: { id: "run-1" } }),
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
