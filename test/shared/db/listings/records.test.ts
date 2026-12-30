import { assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { hmacHash } from "#crypto/hashing.ts";
import { execute, queryOne } from "#db/client.ts";
import { listingDayPricesPart } from "#db/listing-prices.ts";
import { listingLinkPart } from "#db/listings/catalog.ts";
import {
  createListing,
  getAllListings,
  getListingsBySlugs,
  getListingWithCount,
  getStoredListingsWithCountsByIds,
  getStoredListingWithCount,
  listingNamesByIds,
  requireListingsWithCountsByIds,
  requireListingWithCount,
  updateListing,
} from "#db/listings/records.ts";
import { PRICE_TYPE_BASE } from "#db/price-types.ts";
import { enableQueryLog } from "#db/query-log.ts";
import { getQueryLog } from "#db/query-log-read.ts";
import { settings } from "#db/settings.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { getAllCacheStats } from "#shared/cache-registry.ts";
import { setupListingAndAttendee } from "#test-utils/attendees/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestListing,
  deactivateTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { readTestPart, recordQueries } from "#test-utils/record-queries.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

const getListingDayPrices = (listingId: number) =>
  readTestPart(listingDayPricesPart(listingId));

describeWithEnv("db > listings > records", { db: true, triggers: true }, () => {
  describe("batch queries", () => {
    it("getListingsBySlugs returns empty array for empty slugs", async () => {
      const result = await getListingsBySlugs([]);
      expect(result).toEqual([]);
    });

    it("getStoredListingsWithCountsByIds asks the database nothing for no ids", async () => {
      await withRequestContext(async () => {
        enableQueryLog();
        expect(await getStoredListingsWithCountsByIds([])).toEqual([]);
        expect(getQueryLog()).toEqual([]);
      });
    });

    it("getListingsBySlugs returns listings in slug order", async () => {
      const listing1 = await createTestListing({
        maxAttendees: 10,
        name: "Batch A",
        thankYouUrl: "https://example.com",
      });
      const listing2 = await createTestListing({
        maxAttendees: 20,
        name: "Batch B",
        thankYouUrl: "https://example.com",
      });

      const results = await getListingsBySlugs([listing2.slug, listing1.slug]);
      expect(results.length).toBe(2);
      expect(results[0]?.id).toBe(listing2.id);
      expect(results[1]?.id).toBe(listing1.id);
    });

    it("getListingsBySlugs returns null for missing slugs", async () => {
      const listing = await createTestListing({
        maxAttendees: 10,
        name: "Exists",
        thankYouUrl: "https://example.com",
      });

      const results = await getListingsBySlugs([listing.slug, "missing"]);
      expect(results.length).toBe(2);
      expect(results[0]).not.toBeNull();
      expect(results[1]).toBeNull();
    });
  });

  describe("bounded name lookups", () => {
    it("reads the listing choices and their sort fields, including inactive listings", async () => {
      const alpha = await createTestListing({
        maxAttendees: 10,
        name: "Alpha",
      });
      const beta = await createTestListing({ maxAttendees: 10, name: "Beta" });
      await deactivateTestListing(beta.id);

      await withRequestContext(async () => {
        enableQueryLog();
        const options = await readTestPart(listingLinkPart());

        expect(options).toMatchObject([
          { active: true, id: alpha.id, name: "Alpha", sortOrder: 0 },
          { active: false, id: beta.id, name: "Beta", sortOrder: 0 },
        ]);
        expect(getQueryLog().map((entry) => entry.sql)).toEqual([
          "SELECT listing.id AS id, listing.name AS name, listing.active AS active, listing.sort_order AS sortOrder, listing.listing_type AS listingType, listing.date AS date, listing.bookable_days AS bookableDays, listing.customisable_days AS customisableDays, listing.duration_days AS durationDays, listing.maximum_days_after AS maximumDaysAfter, listing.minimum_days_before AS minimumDaysBefore FROM listings AS listing ORDER BY listing.id",
        ]);
      });
    });

    it("offers no choices with no listings", async () => {
      expect(await readTestPart(listingLinkPart())).toEqual([]);
    });

    it("listingNamesByIds returns decrypted names only for the given ids", async () => {
      const alpha = await createTestListing({
        maxAttendees: 10,
        name: "Alpha",
      });
      const beta = await createTestListing({ maxAttendees: 10, name: "Beta" });

      const names = await listingNamesByIds([alpha.id]);

      expect(names.get(alpha.id)).toBe("Alpha");
      expect(names.has(beta.id)).toBe(false);
    });

    it("listingNamesByIds returns an empty map for no ids", async () => {
      const names = await listingNamesByIds([]);
      expect(names.size).toBe(0);
    });
  });
});

describeWithEnv(
  "db > listings > getStoredListingWithCount",
  { db: true, triggers: true },
  () => {
    it("returns the listing's own stored values, not inherited defaults", async () => {
      // Set the default first; creating the listing then invalidates the
      // listings cache, so the resolving read sees the default live.
      await settings.update.listingDefaults({ hidden: true });
      const listing = await createTestListing({
        hidden: false,
        useDefaults: true,
      });
      // The resolving read overlays the default…
      expect((await getListingWithCount(listing.id))?.hidden).toBe(true);
      // …the stored read preserves the listing's own column, so an edit save
      // built from it can't bake the default into the row.
      expect((await getStoredListingWithCount(listing.id))?.hidden).toBe(false);
    });

    it("returns null for a missing listing", async () => {
      expect(await getStoredListingWithCount(99999)).toBeNull();
    });

    it("required listing lookup names a missing listing", async () => {
      await expect(requireListingWithCount(99999)).rejects.toThrow(
        "Listing not found: 99999",
      );
    });

    it("required listing batch names the first missing listing", async () => {
      await expect(
        requireListingsWithCountsByIds([99998, 99999]),
      ).rejects.toThrow("Listing not found: 99998");
    });

    it("required listing lookup returns the listing it names", async () => {
      const listing = await createTestListing({ name: "Present And Counted" });
      expect((await requireListingWithCount(listing.id)).name).toBe(
        "Present And Counted",
      );
    });
  },
);

describeWithEnv(
  "db > listings > price and image writes",
  {
    db: true,
    triggers: true,
  },
  () => {
    const insertPriced = async () =>
      await createListing({
        dayPrices: { 2: 500 },
        maxAttendees: 10,
        maxPrice: 0,
        name: "Price Sync",
        slug: "price-sync",
        slugIndex: await hmacHash("price-sync"),
        unitPrice: 700,
      });

    /** The base price the listing mirrors into its price rows. */
    const storedBasePrice = async (
      listingId: number,
    ): Promise<number | undefined> => {
      const row = await queryOne<{ unit_price: number }>(
        sql`SELECT unit_price FROM listing_prices WHERE listing_id = ${listingId} AND price_type = ${PRICE_TYPE_BASE}`,
      );
      return row?.unit_price;
    };

    it("an insert stores day prices, mirrors the base price, and carries no image", async () => {
      const listing = await insertPriced();
      expect(listing.imageUrl).toBe("");
      expect(listing.imageThumbUrl).toBe("");
      expect(listing.imageAltText).toBe("");
      expect((await getListingDayPrices(listing.id))[2]).toBe(500);
      expect(await storedBasePrice(listing.id)).toBe(700);
    });

    it("an update rewrites the day prices and re-mirrors the base price", async () => {
      const listing = await insertPriced();
      await updateListing(listing.id, {
        dayPrices: { 3: 900 },
        unitPrice: 800,
      });
      const prices = await getListingDayPrices(listing.id);
      expect(prices[2]).toBe(undefined);
      expect(prices[3]).toBe(900);
      expect(await storedBasePrice(listing.id)).toBe(800);
    });

    it("batches day price and image reads on a partial update", async () => {
      const listing = await insertPriced();
      const seen: string[] = [];
      const restore = recordQueries(seen);
      try {
        await updateListing(listing.id, { active: false });
      } finally {
        restore();
      }
      const combined = seen.filter(
        (entry) =>
          entry.startsWith("batch[") &&
          entry.includes("listing_prices") &&
          entry.includes("image_uses"),
      );
      expect(combined).toHaveLength(1);
    });

    it("a booked listing's profit is its income minus its cost", async () => {
      const { listing } = await setupListingAndAttendee({
        email: "profit@example.com",
        listing: { unitPrice: 600 },
        name: "Profit Probe",
      });
      const counted = await requireListingWithCount(listing.id);
      expect(counted.cost).toBe(0);
      expect(counted.profit).toBe(counted.income);
      expect(Number.isFinite(counted.profit)).toBe(true);
    });
  },
);

describeWithEnv(
  "db > listings > cache wiring",
  { db: true, triggers: true },
  () => {
    it("a warm read asks nothing, and dependency writes empty the cache", async () => {
      await createTestListing({ name: "Cache Warmth" });
      await getAllListings();
      await withRequestContext(async () => {
        enableQueryLog();
        await getAllListings();
        expect(getQueryLog()).toEqual([]);
      });

      // Each dependency table's writes must empty the cache again: the next
      // read re-queries. A no-op write still counts — invalidation keys on the
      // statement's table and (for attendees) its written columns.
      const writes: [string, SqlStatement][] = [
        [
          "listing_attendees",
          sql`UPDATE listing_attendees SET quantity = quantity WHERE id = -1`,
        ],
        ["transfers", sql`UPDATE transfers SET id = id WHERE id = -1`],
        [
          "listing_prices",
          sql`UPDATE listing_prices SET unit_price = unit_price WHERE listing_id = -1`,
        ],
        [
          "image_uses",
          sql`UPDATE image_uses SET image_id = image_id WHERE image_id = -1`,
        ],
        ["images", sql`UPDATE images SET id = id WHERE id = -1`],
      ];
      for (const [table, statement] of writes) {
        await execute(statement);
        const calls = await withRequestContext(async () => {
          enableQueryLog();
          await getAllListings();
          return getQueryLog().length;
        });
        expect(
          calls,
          `a write to ${table} must empty the listings cache`,
        ).toBeGreaterThan(0);
      }
    });

    it("cache stats identify the listings cache by name", async () => {
      assertArrayIncludes(
        getAllCacheStats().map((stat) => stat.name),
        ["listings"],
      );
    });
  },
);
