import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { mirrorImages } from "#scripts/etsy-import/mirror.ts";
import type { SiteGateway, SiteImage } from "#scripts/etsy-import/site.ts";
import type { EtsySnapshotRow } from "#scripts/etsy-import/snapshot.ts";

const rowOf = (images: string[]): EtsySnapshotRow => ({
  description: "",
  id: "111",
  images,
  listedOn: null,
  price: null,
  reviewCount: null,
  salePrice: null,
  title: "Organic Face Cream",
  url: null,
});

const noop = () => Promise.resolve();
const empty = () => Promise.resolve([]);

const gatewayOf = (overrides: Partial<SiteGateway> = {}): SiteGateway => ({
  createImage: () => Promise.resolve(7),
  createLink: noop,
  createListing: () => Promise.resolve(9),
  createSource: () =>
    Promise.resolve({
      id: 2,
      name: "Etsy",
      urlPattern: "https://www.etsy.com/listing/{external_id}",
    }),
  listImages: empty,
  listLinks: empty,
  listListings: () => Promise.resolve({ currency: "GBP", listings: [] }),
  listSources: empty,
  updateImageItems: noop,
  updateListing: noop,
  ...overrides,
});

const image = (items: SiteImage["items"]): SiteImage => ({
  id: 50,
  items,
  name: "etsy-111-1",
});

const fetcher = (response: () => Promise<Response>): typeof fetch =>
  response as typeof fetch;

const noFetch = (() => {
  throw new Error("Unexpected image request");
}) as typeof fetch;

const imageResponse = () =>
  new Response(new Uint8Array([1, 2, 3]), {
    headers: { "content-type": "image/jpeg" },
  });

const URL_ONE = "https://i.etsystatic.com/1.jpg";

const runMirror = (
  gateway: SiteGateway,
  images: SiteImage[],
  row: EtsySnapshotRow,
  request: typeof fetch = noFetch,
  limit = 1,
) => mirrorImages({ gateway, listingId: 9, request, row }, images, limit);

const runNew = (gateway: SiteGateway, request: typeof fetch, limit = 1) =>
  runMirror(gateway, [], rowOf([URL_ONE]), request, limit);

const existingReport = async (items: SiteImage["items"]) => {
  const images = [image(items)];
  const report = await runMirror(gatewayOf(), images, rowOf([""]));
  return { images, report };
};

const fail = (message: string) => () => Promise.reject(new Error(message));

describe("Etsy image mirroring", () => {
  test("skips an image already linked to the listing", async () => {
    const { report } = await existingReport([
      { item_id: 9, item_type: "listing" },
    ]);
    expect(report.report.skipped).toBe(1);
    expect(report.errors).toEqual([]);
  });

  test("links an image and keeps its other links", async () => {
    const { images, report } = await existingReport([
      { item_id: 8, item_type: "group" },
    ]);
    expect(report.report.linked).toBe(1);
    expect(images[0]?.items).toEqual([
      { item_id: 8, item_type: "group" },
      { item_id: 9, item_type: "listing" },
    ]);
  });

  test("links an unlinked existing image", async () => {
    const images = [image([])];
    let linked: SiteImage["items"] = []; // single-assignment-ignore: The fake records the linked items once.
    const gateway = gatewayOf({
      updateImageItems: (_id, items) => {
        linked = items;
        return Promise.resolve();
      },
    });
    const report = await runMirror(gateway, images, rowOf([""]));
    expect(report.report.linked).toBe(1);
    expect(linked).toEqual([{ item_id: 9, item_type: "listing" }]);
    expect(images[0]?.items).toEqual(linked);
  });

  test("creates and links a new image", async () => {
    let created = ""; // single-assignment-ignore: The fake records the created image once.
    const report = await runNew(
      gatewayOf({
        createImage: (body) => {
          created = body.name;
          return Promise.resolve(7);
        },
      }),
      fetcher(() => Promise.resolve(imageResponse())),
    );
    expect(report.report.created).toBe(1);
    expect(created).toBe("etsy-111-1");
  });

  test("reports a failed image download, create, or link", async () => {
    const download = await runNew(
      gatewayOf(),
      fetcher(() => Promise.reject(new Error("download failed"))),
    );
    expect(download.errors[0]).toContain("download failed");

    const failures = [
      {
        gateway: gatewayOf({ createImage: fail("create failed") }),
        text: "create failed",
      },
      {
        gateway: gatewayOf({ updateImageItems: fail("link failed") }),
        text: "link failed",
      },
    ];
    for (const failure of failures) {
      const report = await runNew(
        failure.gateway,
        fetcher(() => Promise.resolve(imageResponse())),
      );
      expect(report.errors[0]).toContain(failure.text);
    }
  });

  test("does nothing with no images or a zero limit", async () => {
    const empty = await runMirror(gatewayOf(), [], rowOf([]));
    const limited = await runNew(gatewayOf(), noFetch, 0);
    expect(empty.report).toEqual({
      created: 0,
      failed: 0,
      linked: 0,
      skipped: 0,
    });
    expect(limited.report.created).toBe(0);
  });
});
