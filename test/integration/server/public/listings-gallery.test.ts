import { assert, assertEquals } from "@std/assert";
import { it } from "@std/testing/bdd";
import { setItemsForImage } from "#db/images.ts";
import { formatCurrency } from "#shared/currency/index.ts";
import { makeImage } from "#test-utils/admin-images.ts";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { tomorrowInTz } from "#test-utils/attendee-form/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createDailyTestListing,
  createTestListing,
  pastCloseTime,
} from "#test-utils/db-helpers/listings.ts";
import { enablePublicSite, withSetting } from "#test-utils/settings.ts";

/** Give one listing a library picture and return it. */
const attachImage = async (listingId: number, name: string) => {
  const image = await makeImage(name);
  await setItemsForImage(image.id, [{ id: listingId, kind: "listing" }]);
  return image;
};

describeWithEnv(
  "server public > listings catalog gallery",
  { db: true, triggers: true },
  () => {
    it("text mode keeps the prose cards even with a picture", async () => {
      await enablePublicSite();
      const listing = await createTestListing({ name: "Gallery Plain" });
      await attachImage(listing.id, "Gallery Plain Poster");

      const html = await assertPublicHtml("/listings", "Gallery Plain");
      assert(html.includes('<div class="prose"><h2>Gallery Plain</h2>'));
      assert(!html.includes('class="card-grid"'));
      assert(!html.includes("card-image"));
    });

    it("image mode shows product cards", async () => {
      await enablePublicSite();
      const listing = await createTestListing({
        location: "Gallery Hall",
        name: "Gallery Product",
        unitPrice: 3000,
      });
      const image = await attachImage(listing.id, "Gallery Poster");

      await withSetting({ listing_mode: "image" }, async () => {
        const html = await assertPublicHtml("/listings", "Gallery Product");
        expectIncludesAll(html, [
          'class="card-grid"',
          `<a class="card" href="/ticket/${listing.slug}">`,
          'class="card-image"',
          image.filenameThumb,
          `alt="Alt Gallery Poster"`,
          "Gallery Hall",
          `<span class="card-price">${formatCurrency(3000)}</span>`,
        ]);
        // The gallery card is an index: no prose block, no full description.
        assert(!html.includes('<div class="prose"><h2>Gallery Product</h2>'));
      });
    });

    it("image mode shows the header image as a placeholder on a card with no picture", async () => {
      await enablePublicSite();
      await createTestListing({ name: "Gallery Bare" });

      await withSetting(
        { header_image_url: "logo.png", listing_mode: "image" },
        async () => {
          const html = await assertPublicHtml("/listings", "Gallery Bare");
          expectIncludesAll(html, [
            'class="card-image card-image-placeholder"',
            "/image/logo.png",
          ]);
          // The header image also renders once in the page header.
          assertEquals(html.split("/image/logo.png").length - 1, 2);
        },
      );
    });

    it("image mode keeps a card's own picture over the header image", async () => {
      await enablePublicSite();
      const listing = await createTestListing({ name: "Gallery Pictured" });
      await attachImage(listing.id, "Gallery Pictured Poster");

      await withSetting(
        { header_image_url: "logo.png", listing_mode: "image" },
        async () => {
          const html = await assertPublicHtml("/listings", "Gallery Pictured");
          assert(!html.includes("card-image-placeholder"));
          assertEquals(html.split("/image/logo.png").length - 1, 1);
        },
      );
    });

    it("image mode adds no placeholder when no header image is set", async () => {
      await enablePublicSite();
      await createTestListing({ name: "Gallery Unbranded" });

      await withSetting({ listing_mode: "image" }, async () => {
        const html = await assertPublicHtml("/listings", "Gallery Unbranded");
        assert(!html.includes("card-image"));
      });
    });

    it("image mode keeps the date filter and the unavailable grid", async () => {
      await enablePublicSite();
      const daily = await createDailyTestListing({
        maxAttendees: 100,
        minimumDaysBefore: 0,
        name: "Gallery Daily",
      });
      await attachImage(daily.id, "Gallery Daily Poster");
      const closed = await createTestListing({
        closesAt: pastCloseTime(),
        maxAttendees: 100,
        name: "Gallery Closed",
      });
      await attachImage(closed.id, "Gallery Closed Poster");

      const date = tomorrowInTz();

      await withSetting({ listing_mode: "image" }, async () => {
        const dated = await assertPublicHtml(
          `/listings?date=${date}`,
          "Gallery Daily",
        );
        expectIncludesAll(dated, [
          `href="/ticket/${daily.slug}?date=${date}"`,
          'class="card-grid"',
          "Unavailable",
          "Gallery Closed",
        ]);
      });
    });
  },
);
