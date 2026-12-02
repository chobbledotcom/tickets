import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import type { ImportOptions } from "#scripts/etsy-import/flags.ts";
import { runImport } from "#scripts/etsy-import/import.ts";
import type { ImportReport } from "#scripts/etsy-import/report.ts";
import { importRow } from "#scripts/etsy-import/row.ts";
import {
  createSiteGateway,
  type ImageUpload,
  type SiteGateway,
  type SiteImage,
  type SiteLink,
  type SiteListing,
  type SiteSource,
} from "#scripts/etsy-import/site.ts";
import type { EtsySnapshotRow } from "#scripts/etsy-import/snapshot.ts";

type State = {
  readonly calls: string[];
  readonly created: unknown[];
  readonly createdImages: ImageUpload[];
  readonly currency: string;
  readonly images: SiteImage[];
  readonly links: Map<string, SiteLink[]>;
  readonly listings: SiteListing[];
  readonly sources: SiteSource[];
  readonly updates: { body: unknown; id: number }[];
};

const sourceOf = (id = 2): SiteSource => ({
  id,
  name: "Etsy",
  urlPattern: "https://www.etsy.com/listing/{external_id}",
});

const stateOf = (overrides: Partial<State> = {}): State => ({
  calls: [],
  created: [],
  createdImages: [],
  currency: "GBP",
  images: [],
  links: new Map(),
  listings: [],
  sources: [],
  updates: [],
  ...overrides,
});

const existingState = (overrides: Partial<State> = {}): State =>
  stateOf({
    listings: [{ id: 9, name: "Organic Face Cream" }],
    sources: [sourceOf()],
    ...overrides,
  });

const optionsOf = (overrides: Partial<ImportOptions> = {}): ImportOptions => ({
  command: "import",
  currency: "GBP",
  fuzzy: true,
  imageLimit: 1,
  links: new Map(),
  minScore: 0.7,
  plan: false,
  snapshot: "snapshot.json",
  ...overrides,
});

const rowOf = (overrides: Partial<EtsySnapshotRow> = {}): EtsySnapshotRow => ({
  description: "A calm box",
  id: "111",
  images: [],
  listedOn: null,
  price: { amount: 12.5, currency: "GBP" },
  reviewCount: 0,
  salePrice: null,
  title: "Organic Face Cream | Handmade",
  url: null,
  ...overrides,
});

const linkOf = (linkId: number): SiteLink => ({
  externalId: "111",
  linkId,
  linkType: "listing",
  sourceName: "Etsy",
});

const answered = <T>(state: State, call: string, value: T): Promise<T> => {
  state.calls.push(call); // single-assignment-ignore: The fake records each call once.
  return Promise.resolve(value);
};

const usdRow = () => rowOf({ price: { amount: 12.5, currency: "USD" } });

const expectPending = (report: ImportReport): void => {
  expect(onlyRow(report)).toMatchObject({ price: "pending" });
};

const fail = (message: string) => () => Promise.reject(new Error(message));

const gatewayOf = (state: State): SiteGateway => {
  let nextId = 100; // single-assignment-ignore: The fake gives each write one new id.
  return {
    createImage: (body) => {
      state.calls.push("createImage"); // single-assignment-ignore: The fake records each call once.
      state.createdImages.push(body); // single-assignment-ignore: The fake records each image body once.
      const id = nextId++; // single-assignment-ignore: The fake gives each write one new id.
      state.images.push({ id, items: [], name: body.name }); // single-assignment-ignore: The fake adds each stored image once.
      return Promise.resolve(id);
    },
    createLink: (sourceId, listingId, externalId) => {
      state.calls.push(`link:${sourceId}:${listingId}:${externalId}`); // single-assignment-ignore: The fake records each call once.
      state.links.set(externalId, [linkOf(listingId)]); // single-assignment-ignore: The fake stores each link once.
      return Promise.resolve();
    },
    createListing: (body) => {
      state.calls.push("createListing"); // single-assignment-ignore: The fake records each call once.
      state.created.push(body); // single-assignment-ignore: The fake records each listing body once.
      return Promise.resolve(nextId++); // single-assignment-ignore: The fake gives each write one new id.
    },
    createSource: () => {
      state.calls.push("createSource"); // single-assignment-ignore: The fake records each call once.
      const source = sourceOf();
      state.sources.push(source); // single-assignment-ignore: The fake stores each source once.
      return Promise.resolve(source);
    },
    listImages: () => answered(state, "listImages", state.images),
    listLinks: () =>
      answered(state, "listLinks", [...state.links.values()].flat()),
    listListings: () =>
      answered(state, "listListings", {
        currency: state.currency,
        listings: state.listings,
      }),
    listSources: () => answered(state, "listSources", state.sources),
    updateImageItems: (imageId, items) => {
      state.calls.push(`imageItems:${imageId}`); // single-assignment-ignore: The fake records each call once.
      const index = state.images.findIndex((image) => image.id === imageId);
      const image = state.images[index];
      if (image === undefined) throw new Error("Missing image");
      state.images[index] = { ...image, items }; // single-assignment-ignore: The fake replaces the stored image once.
      return Promise.resolve();
    },
    updateListing: (listingId, body) => {
      state.calls.push(`update:${listingId}`); // single-assignment-ignore: The fake records each call once.
      state.updates.push({ body, id: listingId }); // single-assignment-ignore: The fake records each update once.
      return Promise.resolve();
    },
  };
};

const onlyRow = (report: ImportReport) => {
  const [row] = report.rows;
  if (row === undefined) throw new Error("The report has no row.");
  return row;
};

const expectPriceUpdate = (state: State): void => {
  expect(state.updates).toEqual([
    { body: { description: "A calm box", unit_price: 1250 }, id: 9 },
  ]);
};

const noFetch = (() => {
  throw new Error("The importer fetched an image when it should not.");
}) as typeof fetch;

const run = (
  state: State,
  options = optionsOf(),
  rows: EtsySnapshotRow[] = [rowOf()],
  fetch: typeof globalThis.fetch = noFetch,
  overrides: Partial<SiteGateway> = {},
) =>
  runImport({
    fetch,
    gateway: { ...gatewayOf(state), ...overrides },
    options,
    rows,
  });

const manualRun = async (rows: EtsySnapshotRow[] = [rowOf()]) => {
  const state = existingState();
  const report = await run(
    state,
    optionsOf({ links: new Map([["111", 9]]) }),
    rows,
  );
  return { report, state };
};

describe("Etsy import", () => {
  test("plans a new listing without a source or a write", async () => {
    const state = stateOf();
    const report = await run(state, optionsOf({ plan: true }));
    expect(onlyRow(report)).toMatchObject({
      action: "would-create",
      listingId: null,
      price: "updated",
      via: "create",
    });
    expect(state.calls).toEqual(["listListings", "listSources", "listImages"]);
    expect(report.summary.wouldCreate).toBe(1);
  });

  test("creates a hidden listing, source, link, and price", async () => {
    const state = stateOf();
    const report = await run(state);
    expect(onlyRow(report)).toMatchObject({
      action: "created",
      listingId: 100,
      price: "updated",
      via: "create",
    });
    expect(state.created).toEqual([
      {
        description: "A calm box",
        fields: "email",
        hidden: true,
        listing_type: "standard",
        max_attendees: 100,
        max_quantity: 10,
        name: "Organic Face Cream",
        unit_price: 1250,
      },
    ]);
    expect(state.calls).toContain("createSource");
    expect(state.calls).toContain("link:2:100:111");
    expect(report.summary.created).toBe(1);
  });

  test("updates the price of a linked listing and links no image twice", async () => {
    const state = existingState({
      images: [
        {
          id: 50,
          items: [{ item_id: 9, item_type: "listing" }],
          name: "etsy-111-1",
        },
      ],
      links: new Map([["111", [linkOf(9)]]]),
    });
    const report = await run(state, optionsOf(), [
      rowOf({ images: ["https://i.etsystatic.com/1.jpg"] }),
    ]);
    expect(onlyRow(report)).toMatchObject({
      action: "updated",
      images: { created: 0, failed: 0, linked: 0, skipped: 1 },
      listingId: 9,
      via: "link",
    });
    expectPriceUpdate(state);
    expect(state.calls).not.toContain("createListing");
    expect(state.createdImages).toEqual([]);
  });

  test("links a manual match and updates its price", async () => {
    const { report, state } = await manualRun();
    expect(onlyRow(report)).toMatchObject({
      action: "linked",
      listingId: 9,
      via: "manual",
    });
    expect(state.calls).toContain("link:2:9:111");
    expectPriceUpdate(state);
  });

  test("leaves a price in another currency alone and updates the description", async () => {
    const { report, state } = await manualRun([usdRow()]);
    expectPending(report);
    expect(state.updates).toEqual([
      { body: { description: "A calm box" }, id: 9 },
    ]);
    expect(report.summary.pricePending).toBe(1);
  });

  test("updates a price without writing an empty description", async () => {
    const { report, state } = await manualRun([rowOf({ description: "" })]);
    expect(state.updates).toEqual([{ body: { unit_price: 1250 }, id: 9 }]);
    expect(onlyRow(report).price).toBe("updated");
  });

  test("skips an empty description and a price in another currency", async () => {
    const { report, state } = await manualRun([
      rowOf({ description: "", price: { amount: 12.5, currency: "USD" } }),
    ]);
    expect(state.updates).toEqual([]);
    expectPending(report);
  });

  test("reports a broken link and an ambiguous name", async () => {
    const broken = existingState({ links: new Map([["111", [linkOf(99)]]]) });
    const brokenReport = await run(broken);
    expect(onlyRow(brokenReport).action).toBe("error");
    expect(onlyRow(brokenReport).errors[0]).toMatch(/listing 99/);

    const ambiguous = existingState({
      listings: [
        { id: 1, name: "Organic Face Cream" },
        { id: 2, name: "organic face cream" },
      ],
    });
    const ambiguousReport = await run(ambiguous);
    expect(onlyRow(ambiguousReport).errors[0]).toMatch(/Use --link/);
  });

  test("stops before a write when the site has two Etsy sources", async () => {
    const state = stateOf({ sources: [sourceOf(), sourceOf(3)] });
    await expect(run(state)).rejects.toThrow(/more than one Etsy source/);
    expect(state.calls).toEqual(["listListings", "listSources"]);
  });

  test("reports an image failure and keeps the created listing", async () => {
    const state = stateOf();
    const failingFetch = (() => {
      throw new Error("image failed");
    }) as typeof fetch;
    const report = await run(
      state,
      optionsOf({ imageLimit: 1 }),
      [rowOf({ images: ["https://i.etsystatic.com/1.jpg"] })],
      failingFetch,
    );
    const row = onlyRow(report);
    expect(row.action).toBe("created");
    expect(row.errors[0]).toMatch(/image failed/);
    expect(row.images.failed).toBe(1);
    expect(report.summary.imageFailures).toBe(1);
  });

  test("creates a listing at zero when the price is in another currency", async () => {
    const state = stateOf();
    const report = await run(state, optionsOf(), [usdRow()]);
    expect(onlyRow(report).action).toBe("created");
    expectPending(report);
    expect(state.created[0]).toMatchObject({ unit_price: 0 });
  });

  test("plans linked, manual, and fuzzy rows", async () => {
    const linked = await run(
      existingState({ links: new Map([["111", [linkOf(9)]]]) }),
      optionsOf({ plan: true }),
    );
    expect(onlyRow(linked)).toMatchObject({
      action: "would-update",
      listingId: 9,
    });

    const manual = await run(
      existingState(),
      optionsOf({ links: new Map([["111", 9]]), plan: true }),
    );
    expect(onlyRow(manual)).toMatchObject({
      action: "would-link",
      via: "manual",
    });

    const fuzzy = await run(
      existingState({ listings: [{ id: 9, name: "Organic Face Cream" }] }),
      optionsOf({ plan: true }),
      [rowOf({ title: "Organic Face Cream Deluxe | Handmade" })],
    );
    expect(onlyRow(fuzzy)).toMatchObject({
      action: "would-link",
      score: expect.any(Number),
      via: "fuzzy",
    });

    const pending = await run(stateOf(), optionsOf({ plan: true }), [
      rowOf({ price: { amount: 12.5, currency: "USD" } }),
    ]);
    expect(onlyRow(pending).price).toBe("pending");
  });

  test("reports external link conflicts", async () => {
    const two = existingState({
      links: new Map([["111", [linkOf(9), linkOf(10)]]]),
    });
    await expect(run(two)).rejects.toThrow(/more than one link/);

    const wrong = existingState({
      links: new Map([["111", [{ ...linkOf(9), linkType: "group" }]]]),
    });
    expect(onlyRow(await run(wrong)).errors[0]).toContain("points at a group");

    const lookup = existingState();
    await expect(
      run(lookup, optionsOf(), [rowOf()], noFetch, {
        listLinks: fail("lookup failed"),
      }),
    ).rejects.toThrow(/lookup failed/);
  });

  test("ignores a link without an external id", async () => {
    const state = existingState({
      links: new Map([["111", [{ ...linkOf(9), externalId: null }]]]),
    });
    const report = await run(state, optionsOf({ plan: true }), []);
    expect(report.rows).toEqual([]);
  });

  test("reports a manual miss and a row without a title", async () => {
    const manual = await run(
      existingState(),
      optionsOf({ links: new Map([["111", 99]]) }),
    );
    expect(onlyRow(manual).errors[0]).toContain("listing 99");

    const untitled = await run(existingState(), optionsOf(), [
      rowOf({ title: " " }),
    ]);
    expect(onlyRow(untitled).errors[0]).toContain("no title");
  });

  test("reports create, link, and price failures", async () => {
    const created = await run(stateOf(), optionsOf(), [rowOf()], noFetch, {
      createListing: fail("create failed"),
    });
    expect(onlyRow(created).errors[0]).toContain("create failed");

    const linked = await run(stateOf(), optionsOf(), [rowOf()], noFetch, {
      createLink: fail("link failed"),
    });
    expect(onlyRow(linked)).toMatchObject({
      action: "created",
      errors: ["link failed"],
    });

    const manual = await run(
      existingState(),
      optionsOf({ links: new Map([["111", 9]]) }),
      [rowOf()],
      noFetch,
      { createLink: fail("link failed") },
    );
    expect(onlyRow(manual).errors[0]).toContain("link failed");

    const price = await run(
      existingState({ links: new Map([["111", [linkOf(9)]]]) }),
      optionsOf(),
      [rowOf()],
      noFetch,
      { updateListing: fail("price failed") },
    );
    expect(onlyRow(price)).toMatchObject({
      action: "error",
      errors: ["price failed"],
      price: "pending",
    });
  });

  test("answers a row that has no Etsy source", async () => {
    const report = await importRow({
      gateway: gatewayOf(stateOf()),
      images: [],
      links: new Map(),
      listings: [],
      options: optionsOf(),
      request: noFetch,
      row: rowOf(),
      source: null,
    });
    expect(report.errors[0]).toContain("Etsy source is missing");
  });

  test("skips images when the site does not serve the library", async () => {
    const transport = (request: unknown, status: number) => {
      const { path } = request as { path: string };
      if (path.endsWith("/images")) {
        return Promise.resolve({ data: { error: "no library" }, status });
      }
      if (path.endsWith("/listings")) {
        return Promise.resolve({
          data: { currency: "GBP", listings: [] },
          status: 200,
        });
      }
      return Promise.resolve({
        data: { "external-sources": [] },
        status: 200,
      });
    };
    const skipped = await runImport({
      fetch: noFetch,
      gateway: createSiteGateway((request) => transport(request, 404)),
      options: optionsOf({ plan: true }),
      rows: [],
    });
    expect(skipped.imageError).toContain("image library");

    await expect(
      runImport({
        fetch: noFetch,
        gateway: createSiteGateway((request) => transport(request, 500)),
        options: optionsOf({ plan: true }),
        rows: [],
      }),
    ).rejects.toThrow(/status 500/);
  });
});
