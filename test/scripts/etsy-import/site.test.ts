import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { createSiteGateway, freshReads } from "#scripts/etsy-import/site.ts";

type Request = { body?: unknown; method: string; path: string };

const call = (request: unknown): Request => request as Request;

const transportOf = (answer: (request: Request) => unknown) => {
  const calls: Request[] = [];
  const transport = (request: unknown) => {
    const value = call(request);
    calls.push(value); // single-assignment-ignore: The fake records each request once.
    const data = answer(value);
    if (data === undefined) {
      throw new Error(`No fake response for ${value.method} ${value.path}`);
    }
    return Promise.resolve({ data, status: 200 });
  };
  return { calls, transport };
};

const source = {
  created: "2026-01-01T00:00:00.000Z",
  id: 2,
  name: "Etsy",
  url_pattern: "https://www.etsy.com/listing/{external_id}",
};

const image = {
  alt_text: "",
  id: 3,
  items: [],
  name: "etsy-1-1",
  thumb_url: "https://example/thumb",
  url: "https://example/full",
};

const link = {
  created: "2026-01-01T00:00:00.000Z",
  external_id: "111",
  id: 4,
  link_id: 1,
  link_type: "listing",
  source_id: 2,
  url: "https://www.etsy.com/listing/111",
};

describe("Etsy site gateway", () => {
  test("adds a fresh query to every GET and nothing to a write", async () => {
    const { calls, transport } = transportOf(() => ({}));
    const fresh = freshReads(transport, () => "nonce");
    await fresh({ method: "GET", path: "/api/admin/listings" });
    await fresh({
      method: "GET",
      path: "/api/admin/external-sources/lookup?external_id=111",
    });
    await fresh({ body: {}, method: "POST", path: "/api/admin/listings" });
    expect(calls.map((entry) => entry.path)).toEqual([
      "/api/admin/listings?_=nonce",
      "/api/admin/external-sources/lookup?external_id=111&_=nonce",
      "/api/admin/listings",
    ]);
  });

  test("uses a generated nonce by default", async () => {
    const { calls, transport } = transportOf(() => ({}));
    await freshReads(transport)({ method: "GET", path: "/api/admin/images" });
    expect(calls[0]?.path).toMatch(/^\/api\/admin\/images\?_=[0-9a-f-]+$/);
  });

  test("refuses an invalid source link answer", async () => {
    const { transport } = transportOf(() => ({}));
    const gateway = createSiteGateway(transport);
    await expect(gateway.listLinks(2)).rejects.toThrow(/answer is invalid/);
  });

  test("leaves the currency null when the site does not name one", async () => {
    const { transport } = transportOf(() => ({ listings: [] }));
    const gateway = createSiteGateway(transport);
    expect(await gateway.listListings()).toEqual({
      currency: null,
      listings: [],
    });
  });

  test("refuses a listing answer with a broken currency", async () => {
    const { transport } = transportOf(() => ({ currency: 7, listings: [] }));
    const gateway = createSiteGateway(transport);
    await expect(gateway.listListings()).rejects.toThrow(/has no currency/);
  });

  test("reads and writes through the typed API", async () => {
    const { calls, transport } = transportOf((request) => {
      const key = `${request.method} ${request.path.split("?")[0]}`;
      return {
        "GET /api/admin/external-sources": { "external-sources": [source] },
        "GET /api/admin/external-sources/2/links": { links: [link] },
        "GET /api/admin/images": { images: [image] },
        "GET /api/admin/listings": {
          currency: "GBP",
          listings: [{ id: 1, name: "Organic Face Cream", slug: "cream" }],
        },
        "POST /api/admin/external-sources": { source },
        "POST /api/admin/external-sources/2/links": { link },
        "POST /api/admin/images": { image },
        "POST /api/admin/listings": {
          listing: { id: 5, name: "Organic Face Cream", slug: "cream" },
        },
        "PUT /api/admin/images/3": { image },
        "PUT /api/admin/listings/5": {
          listing: { id: 5, name: "Organic Face Cream", slug: "cream" },
        },
      }[key];
    });
    const gateway = createSiteGateway(transport);
    expect(await gateway.listListings()).toEqual({
      currency: "GBP",
      listings: [{ id: 1, name: "Organic Face Cream" }],
    });
    expect(await gateway.listSources()).toEqual([
      {
        id: 2,
        name: "Etsy",
        urlPattern: "https://www.etsy.com/listing/{external_id}",
      },
    ]);
    expect(await gateway.listImages()).toEqual([
      { id: 3, items: [], name: "etsy-1-1" },
    ]);
    expect(await gateway.listLinks(2)).toEqual([
      {
        externalId: "111",
        linkId: 1,
        linkType: "listing",
        sourceName: "Etsy",
      },
    ]);
    expect(await gateway.createSource()).toEqual({
      id: 2,
      name: "Etsy",
      urlPattern: "https://www.etsy.com/listing/{external_id}",
    });
    await gateway.createLink(2, 1, "111");
    expect(
      await gateway.createListing({
        description: "",
        fields: "email",
        hidden: true,
        listing_type: "standard",
        max_attendees: 100,
        max_quantity: 10,
        name: "Organic Face Cream",
        unit_price: 0,
      }),
    ).toBe(5);
    expect(
      await gateway.createImage({
        alt_text: "",
        content_type: "image/jpeg",
        file: "AQID",
        name: "etsy-1-1",
      }),
    ).toBe(3);
    await gateway.updateImageItems(3, [{ item_id: 5, item_type: "listing" }]);
    await gateway.updateListing(5, { unit_price: 1250 });
    expect(calls.map((entry) => `${entry.method} ${entry.path}`)).toEqual([
      "GET /api/admin/listings",
      "GET /api/admin/external-sources",
      "GET /api/admin/images",
      "GET /api/admin/external-sources/2/links",
      "POST /api/admin/external-sources",
      "POST /api/admin/external-sources/2/links",
      "POST /api/admin/listings",
      "POST /api/admin/images",
      "PUT /api/admin/images/3",
      "PUT /api/admin/listings/5",
    ]);
  });
});
