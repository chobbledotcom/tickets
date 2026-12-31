import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { setImagesForItem } from "#db/images.ts";
import { settings } from "#db/settings.ts";
import {
  type BookingPageRenderInput,
  bookingPageFields,
} from "#features/public/render-context.ts";
import { currentRequestStore } from "#shared/request/context.ts";
import { makeImage } from "#test-utils/admin-images.ts";
import { resolved } from "#test-utils/booking-model-fixtures.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { disablePublicSite, enablePublicSite } from "#test-utils/settings.ts";

/** A one-listing booking page input with no packages, questions, or children:
 * the plain page the tests below vary. */
const renderInput = (
  overrides: Partial<BookingPageRenderInput> = {},
): BookingPageRenderInput => ({
  allListingIds: [1],
  children: [],
  childrenByParentId: new Map(),
  galleryTarget: null,
  includeHolidays: false,
  listings: [resolved({ id: 1 })],
  packages: [],
  pageListingIds: [1],
  terms: "",
  ...overrides,
});

const renderFields = (
  overrides: Partial<BookingPageRenderInput> = {},
  options?: Parameters<typeof withRequestContext>[1],
) =>
  withRequestContext(() => bookingPageFields(renderInput(overrides)), options);

const twoListings = (): Partial<BookingPageRenderInput> => ({
  allListingIds: [1, 2],
  pageListingIds: [1, 2],
});

describeWithEnv(
  "the booking page's render context",
  { db: true, triggers: true },
  () => {
    it("builds the site menu, group caps, and page reads when the site is on", async () => {
      await enablePublicSite();
      const out = await renderFields({
        galleryTarget: { id: 1, type: "listing" },
      });
      expect("nav" in out.fields).toBe(true);
      expect(out.fields.attributesByListing).toEqual(new Map());
      expect(out.fields.groupIdsByListingId).toBeInstanceOf(Map);
      expect(out.fields.groupRemainingByGroupId).toBeInstanceOf(Map);
      expect(out.listings.map((entry) => entry.listing.id)).toEqual([1]);
    });

    it("builds no site menu on an embedded page", async () => {
      await enablePublicSite();
      const out = await renderFields(twoListings(), { iframe: true });
      expect("nav" in out.fields).toBe(false);
    });

    it("builds no site menu when the public site is off", async () => {
      await disablePublicSite();
      const out = await renderFields(twoListings());
      expect("nav" in out.fields).toBe(false);
    });

    it("resolves the site footer's picture into the page's image table", async () => {
      await disablePublicSite();
      const image = await makeImage("RenderCtxFooter");
      await settings.update.siteFooter(
        `Visit us.![RenderCtxFooter](img#${image.id})`,
      );
      await withRequestContext(async () => {
        await bookingPageFields(renderInput());
        expect(currentRequestStore()?.pageImageUrls?.get(image.id)).toBe(
          `/image/${image.filename}`,
        );
      });
    });

    it("runs no footer lookup on an embedded page", async () => {
      await disablePublicSite();
      const image = await makeImage("RenderCtxEmbed");
      await settings.update.siteFooter(
        `Note.![RenderCtxEmbed](img#${image.id})`,
      );
      await withRequestContext(
        async () => {
          await bookingPageFields(renderInput());
          expect(currentRequestStore()?.pageImageUrls?.has(image.id)).toBe(
            false,
          );
        },
        { iframe: true },
      );
    });

    it("reads the header entity's gallery pictures", async () => {
      await disablePublicSite();
      const listing = await createTestListing({ name: "Gallery Item" });
      const image = await makeImage("RenderCtxGallery");
      await setImagesForItem({
        imageIds: [image.id],
        itemId: listing.id,
        itemType: "listing",
      });
      const out = await renderFields({
        allListingIds: [listing.id],
        galleryTarget: { id: listing.id, type: "listing" },
        listings: [resolved({ id: listing.id })],
        pageListingIds: [listing.id],
      });
      expect(out.fields.galleryImages.map((row) => row.filename)).toEqual([
        image.filename,
      ]);
    });

    it("leaves the gallery empty when the page has no header entity", async () => {
      await disablePublicSite();
      const out = await renderFields(twoListings());
      expect(out.fields.galleryImages).toEqual([]);
    });

    it("includes groupImage when the gallery target is a group", async () => {
      await disablePublicSite();
      const out = await renderFields({
        galleryTarget: { id: 1, type: "group" },
        groupDescription: "Group info",
      });
      expect("groupImage" in out.fields).toBe(true);
    });
  },
);
