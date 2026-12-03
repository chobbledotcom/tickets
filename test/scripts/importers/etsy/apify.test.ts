import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { scrapeEtsyShop } from "#scripts/importers/etsy/apify.ts";
import { requestLines, stubFetch } from "#test-utils/fetch-stub.ts";
import { answer } from "./transport-support.ts";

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

    expect(await scrape()).toEqual(rows);
    expect(requestLines(requests)).toEqual([
      "POST https://api.apify.com/v2/acts/unfenced-group~etsy-scraper/runs",
      "GET https://api.apify.com/v2/actor-runs/run-1",
      "GET https://api.apify.com/v2/actor-runs/run-1/dataset",
      "GET https://api.apify.com/v2/datasets/dataset-1/items?clean=true",
    ]);
    const init: RequestInit | undefined = requests.calls[0]?.args[1];
    expect(new Headers(init?.headers).get("authorization")).toBe(
      `Bearer ${token}`,
    );
    expect(JSON.parse(String(init?.body))).toEqual({
      fetchDetails: true,
      marketplace: "uk",
      maxItems: 40,
      startUrls: [{ url: shop }],
    });
  });

  test("refuses a blank token before contacting Apify", async () => {
    using requests = stubFetch(new Error("Unexpected Apify request"));
    await expect(scrape(" ")).rejects.toThrow(
      "Set APIFY_TOKEN or APIFY_API_TOKEN to scrape Etsy.",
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
