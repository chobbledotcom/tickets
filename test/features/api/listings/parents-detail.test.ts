import { assert, assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getListingWithCount } from "#db/listings/records.ts";
import { getActiveHolidays } from "#features/holidays/db.ts";
import { getAvailableDates } from "#shared/dates.ts";
import { publicDailyParentWithMondayChild } from "#test/features/api/listings/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  bookableStartDates,
  createDailyTestListing,
  createTestListing,
  deactivateTestListing,
} from "#test-utils/db-helpers/listings.ts";
import {
  apiGet,
  apiListingRow,
  apiListingSlugs,
  listingDetail,
  makeParent,
  makeParentWithDeactivatedChild,
} from "#test-utils/parents.ts";
import { enablePublicApi } from "#test-utils/settings.ts";

describeWithEnv(
  "server > parents booking — JSON API detail & collection",
  { db: true, triggers: true },
  () => {
    it("GET /api/listings omits a child listing", async () => {
      await enablePublicApi();
      const { parent, child } = await makeParent();
      const slugs = await apiListingSlugs();
      assertArrayIncludes(slugs, [parent.slug]);
      assert(!slugs.includes(child.slug));
    });

    it("a child listing detail endpoint is not bookable (404)", async () => {
      await enablePublicApi();
      const { child } = await makeParent();
      const res = await apiGet(`/api/listings/${child.slug}`);
      expect(res.status).toBe(404);
    });

    it("an ordinary listing API detail is unaffected", async () => {
      await enablePublicApi();
      const listing = await createTestListing({ name: "Plain" });
      const { listing: detail } = await listingDetail(listing.slug);
      expect(detail.slug).toBe(listing.slug);
      expect(detail.maxPurchasable).toBeGreaterThan(0);
    });

    it("a parent with no bookable child reads sold out in API detail", async () => {
      await enablePublicApi();
      // A child with no capacity is its parent's only child, so the parent has
      // no bookable child and is sold out.
      const { parent } = await makeParent({ children: [{ maxAttendees: 0 }] });
      const { listing: detail } = await listingDetail<{
        isSoldOut: boolean;
        maxPurchasable: number;
      }>(parent.slug);
      expect(detail.isSoldOut).toBe(true);
      expect(detail.maxPurchasable).toBe(0);
    });

    it("API detail of a parent lists its required children with prices", async () => {
      await enablePublicApi();
      const { parent, child } = await makeParent({
        children: [{ unitPrice: 1500 }],
      });
      const { listing: detail } = await listingDetail<{
        children?: { slug: string; unitPrice: number }[];
      }>(parent.slug);
      expect(detail.children).toEqual([
        expect.objectContaining({ slug: child.slug, unitPrice: 1500 }),
      ]);
      expect(detail.children?.[0]).not.toHaveProperty("availableDates");
    });

    it("API detail of an ordinary listing has no children field", async () => {
      await enablePublicApi();
      const listing = await createTestListing({ name: "Plain" });
      const { listing: detail } = await listingDetail<{ children?: unknown }>(
        listing.slug,
      );
      expect(detail.children).toBe(undefined);
    });

    it("API detail omits an inactive child from a parent's children", async () => {
      await enablePublicApi();
      // An inactive child with spare capacity would, unfiltered, read
      // isClosed:false with a positive maxPurchasable while the booking fold
      // rejects it (childActive) — so the detail endpoint must not advertise it,
      // matching the availability endpoint that already reports it unavailable.
      const { parent, okChild } = await makeParentWithDeactivatedChild();
      const { listing: detail } = await listingDetail<{
        children?: { slug: string }[];
      }>(parent.slug);
      const slugs = (detail.children ?? []).map((c) => c.slug);
      expect(slugs).toEqual([okChild.slug]);
    });

    it("GET /api/listings keeps a parent with a bookable child bookable", async () => {
      await enablePublicApi();
      const { parent } = await makeParent();
      const row = await apiListingRow(parent.slug);
      expect(row.isSoldOut).toBe(false);
      expect(row.maxPurchasable).toBeGreaterThan(0);
    });

    it("apiListingRow fails fast with a clear error when the slug is absent", async () => {
      // The helper must not silently return undefined (a non-null assertion lies
      // to TypeScript); it names the missing slug so a broken test points here,
      // not at a cryptic downstream TypeError.
      await enablePublicApi();
      await expect(apiListingRow("does-not-exist")).rejects.toThrow(
        'no listing with slug "does-not-exist" found',
      );
    });

    it("only shows the active daily child and its dates", async () => {
      await enablePublicApi();
      const { parent, child, children } = await makeParent({
        children: [{ daily: true }, {}],
      });
      await deactivateTestListing(children[1]!.id);
      const { listing } = await listingDetail<{ children: unknown[] }>(
        parent.slug,
      );
      expect(listing.children).toEqual([
        expect.objectContaining({
          availableDates: await bookableStartDates(child.id),
          listingType: "daily",
          slug: child.slug,
        }),
      ]);
    });

    it("API detail availableDates of a daily parent equal the child-constrained intersection", async () => {
      // The parent is bookable every weekday, but its only (daily) child is
      // bookable only on Mondays. The API detail must advertise only the dates a
      // child can serve — the intersection — so it never offers a date the web
      // selector removes and the fold rejects.
      const { parent, child } = await publicDailyParentWithMondayChild();

      const holidays = await getActiveHolidays();
      const parentDates = getAvailableDates(
        (await getListingWithCount(parent.id))!,
        holidays,
      );
      const childDates = new Set(await bookableStartDates(child.id));
      const expected = parentDates.filter((d) => childDates.has(d));

      const { listing: detail } = await listingDetail<{
        availableDates: string[];
      }>(parent.slug);
      expect(detail.availableDates).toEqual(expected);
      // The constraint actually removed dates (the parent's own calendar is wider
      // than the intersection) — otherwise the assertion would pass vacuously.
      expect(expected.length).toBeGreaterThan(0);
      expect(expected.length).toBeLessThan(parentDates.length);
    });

    it("a plain daily listing API detail keeps its full calendar", async () => {
      // A daily listing with no child edges is not a parent, so the child-date
      // constraint is a no-op: the API still advertises its own full calendar.
      await enablePublicApi();
      const listing = await createDailyTestListing({ name: "Plain daily" });
      const expected = getAvailableDates(
        (await getListingWithCount(listing.id))!,
        await getActiveHolidays(),
      );
      const { listing: detail } = await listingDetail<{
        availableDates: string[];
      }>(listing.slug);
      expect(detail.availableDates).toEqual(expected);
      expect(expected.length).toBeGreaterThan(0);
    });
  },
);
