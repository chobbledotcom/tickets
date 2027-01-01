import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { buildTicketListing } from "#booking/model.ts";
import { ticketPage } from "#features/public/reservations/ticket-page.tsx";
import { ticketViewPage } from "#features/tickets/templates.tsx";
import { detectIframeMode } from "#shared/request/context.ts";
import { renderListingImage } from "#templates/public/shared.tsx";
import {
  registerPublicTemplateHooks,
  ticketListing,
} from "#test/ui/templates/helpers.ts";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { testListingWithCount, testTokenEntry } from "#test-utils/factories.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import type { ListingWithCount } from "#types";

describeWithEnv(
  "listing images",
  { env: { STORAGE_ZONE_KEY: "testkey", STORAGE_ZONE_NAME: "testzone" } },
  () => {
    beforeAll(setupAdminPageTest);
    registerPublicTemplateHooks();

    describe("renderListingImage", () => {
      it("returns empty string when image_url is empty", () => {
        const html = renderListingImage({ imageThumbUrl: "", imageUrl: "" });
        expect(html).toBe("");
      });

      it("renders img tag with proxy URL when image_url is set", () => {
        const html = renderListingImage({
          imageThumbUrl: "",
          imageUrl: "abc123.jpg",
        });
        expectIncludesAll(html, [
          "/image/abc123.jpg",
          'alt=""',
          'class="listing-image"',
        ]);
      });

      it("uses empty alt text for decorative image", () => {
        const html = renderListingImage({
          imageThumbUrl: "",
          imageUrl: "img.jpg",
        });
        assertStringIncludes(html, 'alt=""');
      });

      it("uses escaped alt text when present", () => {
        const html = renderListingImage({
          imageAltText: 'Front "hero" image',
          imageThumbUrl: "",
          imageUrl: "img.jpg",
        });
        assertStringIncludes(html, 'alt="Front &quot;hero&quot; image"');
      });

      it("uses the thumbnail URL in thumb contexts when one exists", () => {
        const html = renderListingImage(
          { imageThumbUrl: "thumb.webp", imageUrl: "full.webp" },
          "listing-thumbnail",
          { thumb: true },
        );
        assertStringIncludes(html, "/image/thumb.webp");
        assert(!html.includes("/image/full.webp"));
        assertStringIncludes(html, 'class="listing-thumbnail"');
      });

      it("falls back to the full image in thumb contexts when no thumbnail", () => {
        const html = renderListingImage(
          { imageThumbUrl: "", imageUrl: "full.webp" },
          "listing-thumbnail",
          { thumb: true },
        );
        assertStringIncludes(html, "/image/full.webp");
      });

      it("uses the full image outside thumb contexts even when a thumb exists", () => {
        const html = renderListingImage({
          imageThumbUrl: "thumb.webp",
          imageUrl: "full.webp",
        });
        assertStringIncludes(html, "/image/full.webp");
        assert(!html.includes("/image/thumb.webp"));
      });
    });

    it("renders a group image in the ticket header", async () => {
      const html = await withRequestContext(
        () =>
          ticketPage({
            groupImage: {
              imageAltText: "Camp kit display",
              imageThumbUrl: "camp-kit-thumb.webp",
              imageUrl: "camp-kit.webp",
            },
            groupName: "Camp Kit",
            listings: [
              buildTicketListing(testListingWithCount(), false, undefined),
            ],
            slugs: ["camp-kit"],
          }),
        { baseUrl: "https://tickets.example" },
      );

      expectIncludesAll(html, [
        "/image/camp-kit.webp",
        'alt="Camp kit display"',
        '<meta property="og:image" content="https://tickets.example/image/camp-kit.webp">',
      ]);
      assert(!html.includes('property="og:description"'));
    });

    describe("ticketPage with image", () => {
      const renderSingleListing = (ev: ListingWithCount) =>
        ticketPage({
          dates: [],
          listings: [buildTicketListing(ev, false, undefined)],
          slugs: [ev.slug],
          terms: null,
        });

      it("shows listing image when image_url is set", () => {
        const listing = testListingWithCount({ imageUrl: "listing-img.jpg" });
        const html = renderSingleListing(listing);
        expectIncludesAll(html, [
          "/image/listing-img.jpg",
          'class="listing-image"',
        ]);
      });

      it("does not show image when image_url is empty", () => {
        const listing = testListingWithCount({ imageUrl: "" });
        const html = renderSingleListing(listing);
        assert(!html.includes("/image/"));
      });

      it("does not show image in iframe mode", async () => {
        await withRequestContext(() => {
          detectIframeMode(new URL("https://example.com/?iframe=true"));
          const listing = testListingWithCount({
            imageUrl: "listing-img.jpg",
          });
          const html = renderSingleListing(listing);
          assert(!html.includes('class="listing-image"'));
          assert(!html.includes("<img"));
        });
      });
    });

    describe("ticketPage with images", () => {
      it("shows image before each listing with image_url", () => {
        const listings = [
          ticketListing({
            id: 1,
            imageUrl: "img-a.jpg",
            name: "Listing A",
          }),
          ticketListing({
            id: 2,
            imageUrl: "img-b.jpg",
            name: "Listing B",
          }),
        ];
        const html = ticketPage({ listings, slugs: ["slug-a", "slug-b"] });
        expectIncludesAll(html, ["/image/img-a.jpg", "/image/img-b.jpg"]);
      });

      it("does not show images when image_url is empty", () => {
        const listings = [
          ticketListing({ id: 1, imageUrl: "", name: "Listing A" }),
        ];
        const html = ticketPage({ listings, slugs: ["slug-a"] });
        assert(!html.includes("/image/"));
      });
    });

    describe("ticketViewPage ticket count", () => {
      const token = "AABB0011CCDDEEFF";

      it("shows '1 Ticket' for single ticket", () => {
        const cards = [
          {
            entry: testTokenEntry({
              attendee: { id: 1 },
              listing: { id: 1 },
            }),
            token,
          },
        ];
        const html = ticketViewPage(cards);
        assertStringIncludes(html, "1 item");
      });

      it("shows '2 Tickets' for multiple tickets", () => {
        const cards = [
          {
            entry: testTokenEntry({
              attendee: { id: 1 },
              listing: { id: 1 },
            }),
            token: "AABB0011CCDDEEF1",
          },
          {
            entry: testTokenEntry({
              attendee: { id: 2 },
              listing: { id: 2 },
            }),
            token: "AABB0011CCDDEEF2",
          },
        ];
        const html = ticketViewPage(cards);
        assertStringIncludes(html, "2 items");
      });
    });

    describe("ticketViewPage with image", () => {
      const token = "AABB0011CCDDEEFF";

      it("shows image when listing has image_url", () => {
        const cards = [
          {
            entry: testTokenEntry({
              listing: { imageUrl: "ticket-img.jpg" },
            }),
            token,
          },
        ];
        const html = ticketViewPage(cards);
        expectIncludesAll(html, [
          "/image/ticket-img.jpg",
          'class="ticket-card-image"',
        ]);
      });

      it("does not show image when image_url is empty", () => {
        const cards = [
          {
            entry: testTokenEntry({ listing: { imageUrl: "" } }),
            token,
          },
        ];
        const html = ticketViewPage(cards);
        assert(!html.includes("ticket-card-image"));
      });
    });
  },
);
