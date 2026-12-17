/**
 * End-to-end RSS and catalog ordering coverage: categories-only channel links,
 * site timezone formatting, plain-text descriptions with resolved `img#N`
 * image URLs, i18n rebranding, and unified deterministic group/listing order
 * across `/feeds/listings.{rss,ics}`, `/listings`, `/order`, and `/api/listings`.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { resetI18nForTest } from "#i18n";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { createGroup, fetchFeed } from "#test/blackbox/feeds/support.ts";
import { addListing, openShop, uploadImage } from "#test/blackbox/seed.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { withSetting } from "#test-utils/settings.ts";

/** Assert that every label appears in `text` strictly in the given order. */
const expectInOrder = (text: string, labels: readonly string[]): void => {
  const positions = labels.map((label) => {
    const pos = text.indexOf(label);
    expect(pos).toBeGreaterThanOrEqual(0);
    return pos;
  });
  expect(positions).toEqual([...positions].toSorted((a, b) => a - b));
};

describeWithEnv(
  "blackbox > RSS enhancements and unified catalog ordering",
  { db: true, storage: "local" },
  () => {
    it("falls back channel link to home in categories-only mode, formats dates in site timezone, links img#N in plain text, and respects i18n rebranding", () =>
      withSetting({ timezone: "America/New_York" }, async () => {
        using _time = new FakeTime("2026-05-01T10:00:00Z");
        const { api, app } = await openShop();

        const poster = await uploadImage(api, "Poster");
        const flyer = await uploadImage(api, "Flyer");

        await addListing(api, {
          date: "2026-06-15T14:00:00Z",
          description: `**Doors at 9** — see ![Poster](img#${poster.id})`,
          location: "Broadway Hall",
          max_attendees: 50,
          name: "Summer Matinee",
        });
        const group = await createGroup(api, {
          description: `Line-up: ![Flyer](img#${flyer.id})`,
          name: "Jazz Series",
        });
        await addListing(api, {
          date: "2026-06-20T22:00:00Z",
          group_ids: [group.id],
          location: "Blue Room",
          max_attendees: 40,
          name: "Standard Seat",
        });

        // Default mode links to /listings; categories-only mode falls back to /.
        const defaultRss = await fetchFeed("/feeds/listings.rss");
        expectIncludesAll(defaultRss, [
          "<link>https://localhost/listings</link>",
          '    <atom:link href="https://localhost/feeds/listings.rss" rel="self" type="application/rss+xml" />',
          `**Doors at 9** — see ![Poster](https://localhost${poster.url})\nDate: Monday 15 June 2026 at 10:00 EDT\nLocation: Broadway Hall`,
          `Line-up: ![Flyer](https://localhost${flyer.url})\nDate: Saturday 20 June 2026 at 18:00 EDT\nLocation: Blue Room`,
          "<pubDate>Fri, 01 May 2026 10:00:00 GMT</pubDate>",
        ]);
        expect(defaultRss).not.toContain(`img#${poster.id}`);
        expect(defaultRss).not.toContain(`img#${flyer.id}`);
        expect(defaultRss).not.toContain("<strong>");

        const ics = await fetchFeed("/feeds/listings.ics");
        expectIncludesAll(ics, [
          `DESCRIPTION:**Doors at 9** — see ![Poster](https://localhost${poster.url})`,
          `DESCRIPTION:Line-up: ![Flyer](https://localhost${flyer.url})`,
        ]);

        await app.submit("/admin/site/listings", {
          publicListingsMode: "categories",
        });
        const catModeRss = await fetchFeed("/feeds/listings.rss");
        expect(catModeRss).toContain("<link>https://localhost/</link>");
        expect(catModeRss).not.toContain(
          "<link>https://localhost/listings</link>",
        );

        // Rebranding via I18N_REPLACEMENTS updates fallback feed titles and descriptions.
        try {
          using _env = withEnv({ I18N_REPLACEMENTS: "listing|event" });
          resetI18nForTest();
          const rebrandedRss = await fetchFeed("/feeds/listings.rss");
          expectIncludesAll(rebrandedRss, [
            "<title>Events</title>",
            "<description>Events from Events</description>",
          ]);
          const rebrandedIcs = await fetchFeed("/feeds/listings.ics");
          expect(rebrandedIcs).toContain("X-WR-CALNAME:Events");
        } finally {
          resetI18nForTest();
        }
      }));

    it("applies the same deterministic group-and-listing order to feeds, /listings (prose, gallery, date filter), /order, and /api/listings", async () => {
      using _time = new FakeTime("2026-06-01T10:00:00Z");
      const { api, app } = await openShop();
      await app.submit(
        "/admin/settings/advanced",
        { showPublicApi: "true" },
        "/admin/settings/show-public-api",
      );
      await app.submit(
        "/admin/site/order",
        { orderEnabled: "true" },
        "/admin/site/order/toggle",
      );

      // Tier 0: undated regular group + undated standalone listing.
      const clubGroup = await createGroup(api, { name: "Alpha Club" });
      await addListing(api, {
        group_ids: [clubGroup.id],
        max_attendees: 50,
        name: "Club Pass",
      });
      await addListing(api, {
        max_attendees: 50,
        name: "Membership",
      });

      // Tier 1: dated standalone listings interleaved with a dated group and two dated packages.
      const latePkg = await createGroup(api, {
        is_package: true,
        name: "Alpha Late Pack",
      });
      await addListing(api, {
        date: "2026-12-01T19:00:00Z",
        group_ids: [latePkg.id],
        max_attendees: 20,
        name: "December Seat",
      });
      const earlyPkg = await createGroup(api, {
        is_package: true,
        name: "Zeta Early Pack",
      });
      await addListing(api, {
        date: "2026-08-01T19:00:00Z",
        group_ids: [earlyPkg.id],
        max_attendees: 20,
        name: "August Seat",
      });
      await addListing(api, {
        date: "2026-09-10T18:00:00Z",
        max_attendees: 30,
        name: "Early Gig",
      });
      const folkGroup = await createGroup(api, { name: "Folk Collective" });
      await addListing(api, {
        date: "2026-09-18T19:30:00Z",
        group_ids: [folkGroup.id],
        max_attendees: 40,
        name: "Folk Tier",
      });
      await addListing(api, {
        date: "2026-09-20T18:00:00Z",
        max_attendees: 30,
        name: "Late Acoustic",
      });

      // Tier 2: daily regular group (sooner bookable date) + daily standalone listing (later).
      const boatGroup = await createGroup(api, { name: "Boat Hire" });
      await addListing(api, {
        group_ids: [boatGroup.id],
        listing_type: "daily",
        max_attendees: 10,
        minimum_days_before: 1,
        name: "Kayak Slot",
      });
      await addListing(api, {
        listing_type: "daily",
        max_attendees: 10,
        minimum_days_before: 5,
        name: "Bike Hire",
      });

      // Feeds interleave standalone listings, regular groups, and packages in unified order.
      const feedOrder = [
        "Alpha Club",
        "Membership",
        "Zeta Early Pack",
        "Early Gig",
        "Folk Collective",
        "Late Acoustic",
        "Alpha Late Pack",
        "Boat Hire",
        "Bike Hire",
      ];
      expectInOrder(await fetchFeed("/feeds/listings.rss"), feedOrder);
      expectInOrder(await fetchFeed("/feeds/listings.ics"), feedOrder);

      // /listings keeps packages first (in unified order), then interleaves regular groups and listings.
      const publicClient = createApp(inProcess);
      const frontendOrder = [
        "Packages",
        "Zeta Early Pack",
        "Alpha Late Pack",
        "All listings",
        "Alpha Club",
        "Club Pass",
        "Membership",
        "August Seat",
        "Early Gig",
        "Folk Collective",
        "Folk Tier",
        "Late Acoustic",
        "December Seat",
        "Boat Hire",
        "Kayak Slot",
        "Bike Hire",
      ];
      const prosePage = await publicClient.get("/listings");
      expect(prosePage.status).toBe(200);
      expectInOrder(prosePage.html, frontendOrder);

      // Gallery mode and ?date= filtering preserve the same unified order.
      await app.submit("/admin/site/listings", { listingMode: "image" });
      const galleryPage = await publicClient.get("/listings");
      expect(galleryPage.status).toBe(200);
      expectInOrder(galleryPage.html, frontendOrder);

      const dateFiltered = await publicClient.get("/listings?date=2026-06-03");
      expect(dateFiltered.status).toBe(200);
      expectInOrder(dateFiltered.html, [
        "All listings",
        "Alpha Club",
        "Early Gig",
        "Folk Collective",
        "Late Acoustic",
        "Boat Hire",
        "Unavailable",
        "Bike Hire",
      ]);

      // /order and /api/listings also sort packages in unified catalog order.
      const orderPage = await publicClient.get("/order");
      expect(orderPage.status).toBe(200);
      expectInOrder(orderPage.html, ["Zeta Early Pack", "Alpha Late Pack"]);

      const apiRes = await inProcess(
        new Request("http://localhost/api/listings", {
          headers: { host: "localhost" },
        }),
      );
      expect(apiRes.status).toBe(200);
      const apiJson = (await apiRes.json()) as {
        packages: { name: string }[];
      };
      expect(apiJson.packages.map((pkg) => pkg.name)).toEqual([
        "Zeta Early Pack",
        "Alpha Late Pack",
      ]);
    });
  },
);
