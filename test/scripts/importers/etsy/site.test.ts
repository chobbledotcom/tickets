import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  etsyListingLinks,
  etsyListingLinksOf,
  etsySourceMatches,
  oneEtsySource,
  resolveCurrency,
  siteLinks,
  siteListings,
} from "#scripts/importers/etsy/site.ts";
import { freshReads } from "#scripts/importers/site.ts";
import type { AdminApiTransport } from "#shared/admin-api-client.ts";
import { scriptedTransport } from "#test/scripts/importers/transport-support.ts";

const source = (id = 2) => ({
  id,
  name: "Etsy",
  urlPattern: "https://www.etsy.com/listing/{external_id}",
});

const link = (externalId: string, linkId: number) => ({
  externalId,
  linkId,
  linkType: "listing",
  sourceName: "Etsy",
});

const recordingTransport = (): {
  calls: string[];
  transport: AdminApiTransport;
} => {
  const calls: string[] = [];
  const transport: AdminApiTransport = (request) => {
    // single-assignment-ignore: The fake records each request once.
    calls.push(request.path);
    return Promise.resolve({ data: {}, status: 200 });
  };
  return { calls, transport };
};

describe("Etsy site lookups", () => {
  test("selects the one Etsy source and refuses a duplicate", () => {
    const etsy = source();
    const other = { ...etsy, id: 3, name: "Shop" };
    expect(etsySourceMatches([etsy, other])).toEqual([etsy]);
    expect(oneEtsySource([etsy])).toEqual(etsy);
    expect(oneEtsySource([])).toBeNull();
    expect(() => oneEtsySource([etsy, { ...etsy, id: 3 }])).toThrow(
      "The site has more than one Etsy source. Keep one and delete the others.",
    );
  });

  test("uses the override only when the site does not report a currency", () => {
    expect(resolveCurrency("GBP", null)).toBe("GBP");
    expect(resolveCurrency("GBP", "GBP")).toBe("GBP");
    expect(() => resolveCurrency("GBP", "EUR")).toThrow(
      "The site stores prices in GBP, not EUR.",
    );
    expect(resolveCurrency(null, "USD")).toBe("USD");
    expect(() => resolveCurrency(null, null)).toThrow(
      "The site did not name its currency. Pass --currency to set it.",
    );
  });

  test("keeps one Etsy listing link per id and refuses a conflict", () => {
    expect(etsyListingLinksOf([link("111", 1)])).toEqual([
      { etsyId: "111", listingId: 1 },
    ]);
    expect(
      etsyListingLinksOf([
        link("111", 1),
        { ...link("222", 2), linkType: "group" },
      ]),
    ).toEqual([{ etsyId: "111", listingId: 1 }]);
    expect(() => etsyListingLinksOf([link("111", 1), link("111", 2)])).toThrow(
      "Etsy id 111 points at listings 1 and 2. Keep one.",
    );
    expect(() => etsyListingLinksOf([link("111", 1), link("222", 1)])).toThrow(
      "Etsy links 111, 222 point at listing 1. Keep one.",
    );
  });

  test("adds a fresh query to every GET and nothing to a write", async () => {
    const { calls, transport } = recordingTransport();
    const fresh = freshReads(transport, () => "nonce");
    await fresh({ method: "GET", path: "/api/admin/listings" });
    await fresh({
      method: "GET",
      path: "/api/admin/external-sources/lookup?external_id=111",
    });
    await fresh({ body: {}, method: "POST", path: "/api/admin/listings" });
    expect(calls).toEqual([
      "/api/admin/listings?_=nonce",
      "/api/admin/external-sources/lookup?external_id=111&_=nonce",
      "/api/admin/listings",
    ]);
  });

  test("uses a generated nonce by default", async () => {
    const { calls, transport } = recordingTransport();
    await freshReads(transport)({ method: "GET", path: "/api/admin/images" });
    expect(calls[0]).toMatch(/^\/api\/admin\/images\?_=[0-9a-f-]+$/);
  });

  test("refuses an invalid source link answer", async () => {
    const { transport } = scriptedTransport({
      "GET /api/admin/external-sources/2/links": () => ({}),
    });
    await expect(siteLinks(transport, 2)).rejects.toThrow(/answer is invalid/);
  });

  test("requires an Etsy source to refresh listing links", async () => {
    const { calls, transport } = scriptedTransport({
      "GET /api/admin/external-sources": () => ({ "external-sources": [] }),
    });
    await expect(etsyListingLinks(transport)).rejects.toThrow(
      "The Etsy source is missing.",
    );
    expect(calls.map(({ path }) => path)).toEqual([
      "/api/admin/external-sources",
    ]);
  });

  test("reads the listings answer and leaves the currency null when absent", async () => {
    const { transport } = scriptedTransport({
      "GET /api/admin/listings": () => ({
        listings: [{ id: 7, name: "Winter box", slug: "winter" }],
      }),
    });
    expect(await siteListings(transport)).toEqual({
      currency: null,
      listings: [{ groupIds: [], id: 7, name: "Winter box" }],
    });
  });

  test("refuses a listing answer with a broken currency", async () => {
    const { transport } = scriptedTransport({
      "GET /api/admin/listings": () => ({ currency: 7, listings: [] }),
    });
    await expect(siteListings(transport)).rejects.toThrow(
      /response failed validation/,
    );
  });
});
