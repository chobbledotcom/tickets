import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import type { ImportOptions } from "#scripts/etsy-import/flags.ts";
import { runImport } from "#scripts/etsy-import/import.ts";
import type { SiteGateway } from "#scripts/etsy-import/site.ts";
import type { EtsySnapshotRow } from "#scripts/etsy-import/snapshot.ts";

const source = {
  id: 2,
  name: "Etsy",
  urlPattern: "https://www.etsy.com/listing/{external_id}",
};

const gatewayOf = (currency: string | null): SiteGateway => ({
  createImage: () => Promise.reject(new Error("Unexpected image write")),
  createLink: () => Promise.reject(new Error("Unexpected link write")),
  createListing: () => Promise.reject(new Error("Unexpected listing write")),
  createSource: () => Promise.resolve(source),
  listImages: () => Promise.resolve([]),
  listLinks: () =>
    Promise.resolve([
      {
        externalId: "111",
        linkId: 9,
        linkType: "listing",
        sourceName: "Etsy",
      },
    ]),
  listListings: () =>
    Promise.resolve({
      currency,
      listings: [{ id: 9, name: "Organic Face Cream" }],
    }),
  listSources: () => Promise.resolve([source]),
  updateImageItems: () => Promise.reject(new Error("Unexpected image write")),
  updateListing: () => Promise.reject(new Error("Unexpected listing write")),
});

const optionsOf = (currency: string | null): ImportOptions => ({
  command: "import",
  currency,
  fuzzy: true,
  imageLimit: 1,
  links: new Map(),
  minScore: 0.7,
  plan: true,
  snapshot: "snapshot.json",
});

const rowOf = (currency: string): EtsySnapshotRow => ({
  description: "",
  id: "111",
  images: [],
  listedOn: null,
  price: { amount: 12.5, currency },
  reviewCount: 0,
  salePrice: null,
  title: "Organic Face Cream",
  url: null,
});

const planOf = async (
  siteCurrency: string | null,
  override: string | null,
  rowCurrency: string,
) => {
  const report = await runImport({
    fetch: (() => {
      throw new Error("Unexpected image request");
    }) as typeof fetch,
    gateway: gatewayOf(siteCurrency),
    options: optionsOf(override),
    rows: [rowOf(rowCurrency)],
  });
  return report.rows[0]?.price;
};

describe("Etsy import currency", () => {
  test("uses the site currency when no override is given", async () => {
    expect(await planOf("EUR", null, "EUR")).toBe("updated");
  });

  test("uses --currency when the site does not name one", async () => {
    expect(await planOf(null, "GBP", "GBP")).toBe("updated");
  });

  test("refuses a site without currency and without an override", async () => {
    await expect(planOf(null, null, "GBP")).rejects.toThrow(
      /did not name its currency/,
    );
  });
});
