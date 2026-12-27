import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createApi } from "#test/blackbox/api.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { addListing, createdId } from "#test/blackbox/seed.ts";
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
