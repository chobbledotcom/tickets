import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { setImagesForItem } from "#db/images.ts";
import { settings } from "#db/settings.ts";
import {
  bookingPageFields,
  renderCtx,
} from "#features/public/render-context.ts";
import type { TicketCtx } from "#features/public/types.ts";
import { currentRequestStore } from "#shared/request-context.ts";
import { makeImage } from "#test-utils/admin-images.ts";
import { resolved } from "#test-utils/booking-model-fixtures.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { disablePublicSite, enablePublicSite } from "#test-utils/settings.ts";

/** A one-listing booking context with no packages, questions, or children:
 * the plain page the tests below vary. */
const pageCtx = (): TicketCtx => ({
  addOns: [],
  cartDateItems: [],
  childDatesById: new Map(),
  childrenByParentId: new Map(),
  dates: [],
  galleryImages: [],
  galleryTarget: null,
  listings: [resolved({ id: 1 })],
  packageGroupRemainingByGroupId: new Map(),
  packageMemberGroupIds: new Map(),
  packages: [],
  pageHidden: false,
  questionListingMap: new Map(),
  questions: [],
  slugs: ["solo"],
  terms: "",
});

describeWithEnv(
  "the booking page's render context",
  { db: true, triggers: true },
  () => {
    it("builds the site menu and the page's reads when the site is on", async () => {
      await enablePublicSite();
      await withRequestContext(async () => {
        const details = await bookingPageFields(
          { id: 1, type: "listing" },
          [1],
          [1],
        );
        expect("nav" in details.fields).toBe(true);
        expect(details.fields.attributesByListing).toEqual(new Map());
        const out = await renderCtx(pageCtx());
        expect(out.groupIdsByListingId).toBeInstanceOf(Map);
        expect(out.groupRemainingByGroupId).toBeInstanceOf(Map);
        expect(out.listings.map((entry) => entry.listing.id)).toEqual([1]);
      });
    });

    it("builds no site menu on an embedded page", async () => {
      await enablePublicSite();
      await withRequestContext(
        async () => {
          const out = await bookingPageFields(null, [1, 2], [1, 2]);
          expect("nav" in out.fields).toBe(false);
        },
        { iframe: true },
      );
    });

    it("builds no site menu when the public site is off", async () => {
      await disablePublicSite();
      await withRequestContext(async () => {
        const out = await bookingPageFields(null, [1, 2], [1, 2]);
        expect("nav" in out.fields).toBe(false);
      });
    });

    it("resolves the site footer's picture into the page's image table", async () => {
      await disablePublicSite();
      const image = await makeImage("RenderCtxFooter");
      await settings.update.siteFooter(
        `Visit us.![RenderCtxFooter](img#${image.id})`,
      );
      await withRequestContext(async () => {
        await renderCtx(pageCtx());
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
          await renderCtx(pageCtx());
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
      await withRequestContext(async () => {
        const out = await bookingPageFields(
          { id: listing.id, type: "listing" },
          [listing.id],
          [listing.id],
        );
        expect(out.fields.galleryImages.map((row) => row.filename)).toEqual([
          image.filename,
        ]);
      });
    });

    it("leaves the gallery empty when the page has no header entity", async () => {
      await disablePublicSite();
      await withRequestContext(async () => {
        const out = await bookingPageFields(null, [1, 2], [1, 2]);
        expect(out.fields.galleryImages).toEqual([]);
      });
    });
  },
);
