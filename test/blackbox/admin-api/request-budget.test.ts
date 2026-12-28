import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createApi } from "#test/blackbox/api.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import {
  addGroup,
  addListing,
  createdId,
  uploadImage,
} from "#test/blackbox/seed.ts";
import {
  seedCategory,
  seedExternalLink,
  seedReview,
  seedStockItem,
  seedStockLocation,
} from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { SOURCE_BODY, sourcePath } from "#test-utils/external-sources.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";
import { createTestApiKeyToken } from "#test-utils/session.ts";
import { featureSetting, useSetting } from "#test-utils/settings.ts";

const budgetApi = async () => {
  const api = createApi(inProcess, await createTestApiKeyToken());
  const sourceId = await createdId(
    api,
    "/api/admin/external-sources",
    "source",
    SOURCE_BODY,
  );
  return { api, sourceId };
};

describeWithEnv("admin API database budget", { db: true }, () => {
  useSetting(featureSetting("externalSources"));

  it("lists admin listings in at most four database calls", async () => {
    const { api } = await budgetApi();
    await addListing(api, { max_attendees: 10, name: "Hall", unit_price: 500 });
    const read = () => api.get("/api/admin/listings");
    const { calls, result } = await measureWarmRequest(read, read);
    expect(result).toMatchObject({ status: 200 });
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThanOrEqual(4);
  });

  it("reads one hydrated listing in at most four database calls", async () => {
    const { api } = await budgetApi();
    const listing = await addListing(api, {
      max_attendees: 10,
      name: "Hall",
      unit_price: 500,
    });
    const read = () => api.get(`/api/admin/listings/${listing.id}`);
    const { calls, result } = await measureWarmRequest(read, read);
    expect(result).toMatchObject({
      body: { listing: { id: listing.id, name: "Hall" } },
      status: 200,
    });
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThanOrEqual(4);
  });

  it("batches external source link list and search reads", async () => {
    const { api, sourceId } = await budgetApi();
    const listing = await addListing(api, {
      max_attendees: 10,
      name: "Hall",
      unit_price: 500,
    });
    await seedExternalLink(api, sourceId, listing.id, "EXT-1");
    const listRead = () => api.get(`${sourcePath(sourceId)}/links`);
    const listed = await measureWarmRequest(listRead, listRead);
    expect(listed.result).toMatchObject({
      body: { links: [{ external_id: "EXT-1" }] },
      status: 200,
    });
    expect(listed.calls).toBeLessThanOrEqual(4);
    const searchRead = () =>
      api.get(
        `/api/admin/external-sources/links?link_type=listing&link_id=${listing.id}`,
      );
    const searched = await measureWarmRequest(searchRead, searchRead);
    expect(searched.result).toMatchObject({
      body: { links: [{ external_id: "EXT-1" }] },
      status: 200,
    });
    expect(searched.calls).toBeLessThanOrEqual(4);
    expect(
      (await api.get("/api/admin/external-sources/999999/links")).status,
    ).toBe(404);
  });

  it("reads the requested source in at most four database calls", async () => {
    const { api, sourceId } = await budgetApi();
    const read = () => api.get(sourcePath(sourceId));
    const { calls, result } = await measureWarmRequest(read, read);
    expect(result).toMatchObject({
      body: { source: { id: sourceId, name: SOURCE_BODY.name } },
      status: 200,
    });
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThanOrEqual(4);
  });

  for (const [lineCount, payments] of [
    [1, []],
    [2, [{ amount: 200 }, { amount: 100 }]],
  ] as const) {
    it(`books ${lineCount} lines and ${payments.length} payments within 20 database calls`, async () => {
      const { api, sourceId } = await budgetApi();
      const listing = (name: string) =>
        addListing(api, { max_attendees: 10, name, unit_price: 500 });
      const listings = [await listing("Hall"), await listing("Fair")];
      const lines = listings.slice(0, lineCount).map(({ id }) => ({
        listingId: id,
        quantity: 1,
      }));
      const { calls, result } = await measureWarmRequest(
        () => api.get("/api/admin/listings"),
        () =>
          api.post("/api/admin/attendees", {
            email: "buyer@example.com",
            external_id: "ONE",
            external_source_id: sourceId,
            lines,
            name: "Buyer",
            payments,
          }),
      );
      expect(result).toMatchObject({
        body: { attendee: { name: "Buyer" } },
        status: 201,
      });
      expect(calls).toBeGreaterThan(0);
      expect(calls).toBeLessThanOrEqual(20);
    });
  }
});

describeWithEnv("admin API site-pages database budget", { db: true }, () => {
  useSetting(featureSetting("site"));

  it("lists site pages in at most four database calls", async () => {
    const api = createApi(inProcess, await createTestApiKeyToken());
    const pageId = await createdId(api, "/api/admin/site-pages", "page", {
      content: "About text",
      name: "About",
      slug: "about",
    });
    const read = () => api.get("/api/admin/site-pages");
    const { calls, result } = await measureWarmRequest(read, read);
    expect(result).toMatchObject({
      body: { "site-pages": [{ id: pageId, parent: null }] },
      status: 200,
    });
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThanOrEqual(4);
  });
});

describeWithEnv(
  "hydrated admin API database budget",
  { db: true, storage: "local" },
  () => {
    useSetting(featureSetting("categories", "site", "warehouse"));

    it("hydrates groups, categories, reviews, images, and stock endpoints in one data batch", async () => {
      const api = createApi(inProcess, await createTestApiKeyToken());
      const groupId = await addGroup(api, "Summer");
      const categoryId = await seedCategory(api, "Concerts");
      const reviewId = await seedReview(api);
      const { id: imageId } = await uploadImage(api, "Poster");
      const locationId = await seedStockLocation(api, "MAIN", "Main");
      await seedStockItem(api, locationId, "TENT-1", "Tent");
      const checks: [string, number, Record<string, unknown>][] = [
        ["/api/admin/groups", 5, { groups: [{ id: groupId }] }],
        ["/api/admin/categories", 5, { categories: [{ id: categoryId }] }],
        ["/api/admin/reviews", 5, { reviews: [{ id: reviewId }] }],
        ["/api/admin/images", 5, { images: [{ id: imageId }] }],
        [
          "/api/admin/stock-locations",
          5,
          { "stock-locations": [{ id: locationId }] },
        ],
        ["/api/admin/stock-items", 5, { "stock-items": [{ name: "Tent" }] }],
      ];
      for (const [path, maxCalls, body] of checks) {
        const read = () => api.get(path);
        const { calls, result } = await measureWarmRequest(read, read);
        expect(result, path).toMatchObject({ body, status: 200 });
        expect(calls, path).toBeLessThanOrEqual(maxCalls);
      }
      expect((await api.get("/api/admin/stock-locations/999999")).status).toBe(
        404,
      );
    });
  },
);
