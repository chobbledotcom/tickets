import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { mirrorImages } from "#scripts/importers/etsy/images.ts";
import type { EtsySnapshotRow } from "#scripts/importers/etsy/snapshot.ts";
import {
  callBody,
  type Routes,
  scriptedTransport,
} from "./transport-support.ts";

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

const IMAGE_ROW = {
  alt_text: "",
  id: 7,
  items: [],
  name: "etsy-111-1",
  thumb_url: "https://example/thumb",
  url: "https://example/full",
};

const routesOf = (overrides: Routes = {}): Routes => ({
  "POST /api/admin/images": () => ({ image: IMAGE_ROW }),
  "PUT /api/admin/images/7": () => ({ image: IMAGE_ROW }),
  "PUT /api/admin/images/50": () => ({ image: IMAGE_ROW }),
  ...overrides,
});

const imageOf = (
  items: { item_id: number; item_type: "group" | "listing" }[],
) => ({
  id: 50,
  items,
  name: "etsy-111-1",
});

const noFetch = (() => {
  throw new Error("Unexpected image request");
}) as typeof fetch;

const imageResponse = () =>
  new Response(new Uint8Array([1, 2, 3]), {
    headers: { "content-type": "image/jpeg" },
  });

const fetcher = (response: () => Promise<Response>): typeof fetch =>
  response as typeof fetch;

const URL_ONE = "https://i.etsystatic.com/1.jpg";

const runMirror = async (
  images: readonly ReturnType<typeof imageOf>[],
  options: {
    readonly overrides?: Routes;
    readonly request?: typeof fetch;
    readonly row?: EtsySnapshotRow;
    readonly limit?: number;
  } = {},
) => {
  const { calls, transport } = scriptedTransport(routesOf(options.overrides));
  const mirror = await mirrorImages(
    {
      listingId: 9,
      request: options.request ?? noFetch,
      row: options.row ?? rowOf([URL_ONE]),
      transport,
    },
    images,
    options.limit ?? 1,
  );
  return { calls, ...mirror };
};

/** The errors one failing image route answers. */
const failedImage = async (
  route: string,
  message: string,
): Promise<readonly string[]> => {
  const { errors } = await runMirror([], {
    overrides: {
      [route]: () => {
        throw new Error(message);
      },
    },
    request: fetcher(() => Promise.resolve(imageResponse())),
  });
  return errors;
};

describe("Etsy image mirroring", () => {
  test("skips an image already linked to the listing", async () => {
    const { calls, errors, report } = await runMirror([
      imageOf([{ item_id: 9, item_type: "listing" }]),
    ]);
    expect(report).toEqual({
      created: 0,
      failed: 0,
      linked: 0,
      skipped: 1,
    });
    expect(errors).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("links an image and keeps its other links", async () => {
    const { calls, report } = await runMirror([
      imageOf([{ item_id: 8, item_type: "group" }]),
    ]);
    expect(report.linked).toBe(1);
    expect(callBody(calls, "PUT /api/admin/images/50")).toEqual({
      items: [
        { item_id: 8, item_type: "group" },
        { item_id: 9, item_type: "listing" },
      ],
    });
  });

  test("creates and links a new image", async () => {
    const { calls, report } = await runMirror([], {
      request: fetcher(() => Promise.resolve(imageResponse())),
    });
    expect(report.created).toBe(1);
    expect(callBody(calls, "POST /api/admin/images")).toMatchObject({
      alt_text: "Organic Face Cream photograph 1",
      content_type: "image/jpeg",
      file: "AQID",
      name: "etsy-111-1",
    });
    expect(callBody(calls, "PUT /api/admin/images/7")).toEqual({
      items: [{ item_id: 9, item_type: "listing" }],
    });
  });

  test("reports a failed image download, create, or link", async () => {
    const download = await runMirror([], {
      request: fetcher(() => Promise.reject(new Error("download failed"))),
    });
    expect(download.errors[0]).toContain("download failed");
    expect(download.report.failed).toBe(1);

    /* jscpd:ignore-start -- static data, not code */
    const failures = [
      ["POST /api/admin/images", "create failed"],
      ["PUT /api/admin/images/7", "link failed"],
    ] as const;
    /* jscpd:ignore-end */
    for (const [route, message] of failures) {
      expect((await failedImage(route, message))[0]).toContain(message);
    }
  });

  test("does nothing with no images or a zero limit", async () => {
    const empty = await runMirror([], { row: rowOf([]) });
    const limited = await runMirror([], { limit: 0 });
    expect(empty.report).toEqual({
      created: 0,
      failed: 0,
      linked: 0,
      skipped: 0,
    });
    expect(limited.report.created).toBe(0);
  });
});
