import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { handleRequest } from "#routes";
import { addDays } from "#shared/dates/index.ts";
import { todayInTz } from "#shared/timezone/index.ts";
import { makeImage } from "#test-utils/admin-images.ts";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { expectOmitsAll } from "#test-utils/assertions/omissions.ts";
import { expectIncludesAll, expectRedirect } from "#test-utils/assertions.ts";
import { testDate } from "#test-utils/dates.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookAttendee } from "#test-utils/db-helpers/attendee-payments.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import {
  createTestListing,
  deactivateTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { mockRequest } from "#test-utils/request.ts";
import { enablePublicSite } from "#test-utils/settings.ts";

/** Save the site button text in the listing defaults blob. */
const setSiteButtonText = (text: string): Promise<void> =>
  settings.update.listingDefaults({
    ...settings.listingDefaults,
    bookNowText: text,
  });

describeWithEnv("public listing pages", { db: true, triggers: true }, () => {
  describe("the address itself", () => {
    it("redirects the legacy /events address to /listings", async () => {
      await enablePublicSite();
      const response = await handleRequest(mockRequest("/events"));
      expectRedirect(response, /^\/listings$/);
    });

    it("leaves a deeper legacy path alone", async () => {
      // Only the bare address moved; /events/archive was never a page here.
      await enablePublicSite();
      const response = await handleRequest(mockRequest("/events/archive"));
      expect(response.status).toBe(404);
    });

    it("sends a visitor to sign in while the site is not public", async () => {
      const response = await handleRequest(mockRequest("/listings"));
      expectRedirect(response, /^\/admin\/login$/);
    });
  });

  describe("the empty page", () => {
    it("says there is nothing, titled with the site's name, with no way in", async () => {
      // The login footer is a homepage-only affordance (#69), so /listings
      // never carries it.
      await enablePublicSite();
      await settings.update.websiteTitle("My Listings");
      const html = await assertPublicHtml(
        "/listings",
        "No listings listed.",
        "<title>Listings - My Listings</title>",
      );
      expectOmitsAll(html, ['href="/admin/login"', "<h1>My Listings</h1>"]);
    });
  });

  describe("the terms page", () => {
    it("shows the configured terms", async () => {
      await enablePublicSite();
      await settings.update.terms("Use the venue with care.");
      await assertPublicHtml("/terms", "Use the venue with care.");
    });

    it("returns not found when no terms exist", async () => {
      await enablePublicSite();
      const response = await handleRequest(mockRequest("/terms"));
      expect(response.status).toBe(404);
    });
  });

  describe("the page texts' image references", () => {
    it("the homepage text's img#N reference renders the image's uid URL", async () => {
      await enablePublicSite();
      const image = await makeImage("Welcome");
      await settings.update.homepageText(`Hello.![Welcome](img#${image.id})`);
      const html = await assertPublicHtml(
        "/",
        `<img src="/image/${image.filename}" alt="Welcome">`,
      );
      expectOmitsAll(html, ["img#"]);
    });

    it("a group description's img#N reference renders the image's uid URL", async () => {
      await enablePublicSite();
      const image = await makeImage("Festival");
      const group = await createTestGroup({
        description: `A wonderful summer celebration.![Festival](img#${image.id})`,
        name: "Summer Festival",
      });
      await createTestListing({ groupId: group.id, name: "Festival Entry" });
      const html = await assertPublicHtml(
        "/listings",
        `<img src="/image/${image.filename}" alt="Festival">`,
      );
      expectOmitsAll(html, ["img#"]);
    });

    it("the terms' img#N reference renders the image's uid URL", async () => {
      await enablePublicSite();
      const image = await makeImage("TermsSeal");
      await settings.update.terms(`Signed.![TermsSeal](img#${image.id})`);
      const html = await assertPublicHtml(
        "/terms",
        `<img src="/image/${image.filename}" alt="TermsSeal">`,
      );
      expectOmitsAll(html, ["img#"]);
    });
  });

  describe("the call to action on a card", () => {
    it("offers Book now for a listing people attend and Buy now for one they do not", async () => {
      await enablePublicSite();
      const concert = await createTestListing({
        maxAttendees: 100,
        name: "Concert",
      });
      const raffle = await createTestListing({
        maxAttendees: 100,
        name: "Raffle",
        purchaseOnly: true,
      });

      const html = await assertPublicHtml("/listings", "Concert", "Raffle");
      expectIncludesAll(html, [
        `href="/ticket/${concert.slug}">Book now`,
        `href="/ticket/${raffle.slug}">Buy now`,
      ]);
    });

    it("uses the site's button text on listing and group cards", async () => {
      await enablePublicSite();
      const concert = await createTestListing({
        maxAttendees: 100,
        name: "Concert",
      });
      const group = await createTestGroup({
        name: "Summer Festival",
        slug: "summer-festival",
      });
      await createTestListing({
        groupId: group.id,
        maxAttendees: 50,
        name: "Festival Entry",
      });
      await setSiteButtonText("Get tickets");

      const html = await assertPublicHtml(
        "/listings",
        "Concert",
        "Summer Festival",
      );
      expectIncludesAll(html, [
        `href="/ticket/${concert.slug}">Get tickets`,
        `href="/ticket/${group.slug}">Get tickets`,
      ]);
    });

    it("uses a listing's own button text over the site text", async () => {
      await enablePublicSite();
      const concert = await createTestListing({
        bookNowText: "Book the concert",
        maxAttendees: 100,
        name: "Concert",
      });
      const workshop = await createTestListing({
        maxAttendees: 100,
        name: "Workshop",
      });
      await setSiteButtonText("Get tickets");

      const html = await assertPublicHtml("/listings", "Concert", "Workshop");
      expectIncludesAll(html, [
        `href="/ticket/${concert.slug}">Book the concert`,
        `href="/ticket/${workshop.slug}">Get tickets`,
      ]);
    });

    it("uses custom text on a no check-in listing", async () => {
      await enablePublicSite();
      const raffle = await createTestListing({
        bookNowText: "Enter the raffle",
        maxAttendees: 100,
        name: "Raffle",
        purchaseOnly: true,
      });

      const html = await assertPublicHtml("/listings", "Raffle");
      expectIncludesAll(html, [
        `href="/ticket/${raffle.slug}">Enter the raffle`,
      ]);
      expectOmitsAll(html, ["Buy now"]);
    });

    it("escapes custom button text", async () => {
      await enablePublicSite();
      await createTestListing({
        bookNowText: "<script>alert(1)</script>",
        maxAttendees: 100,
        name: "Concert",
      });

      const html = await assertPublicHtml("/listings", "Concert");
      expectOmitsAll(html, ["<script>alert(1)</script>"]);
      expectIncludesAll(html, ["&lt;script&gt;alert(1)&lt;/script&gt;"]);
    });

    it("uses the selected stay length for daily capacity", async () => {
      await enablePublicSite();
      const date = addDays(testDate(todayInTz("UTC")), 2);
      const secondDay = addDays(date, 1);
      const fixed = await createTestListing({
        durationDays: 2,
        listingType: "daily",
        maxAttendees: 1,
        minimumDaysBefore: 0,
        name: "Fixed stay",
      });
      const flexible = await createTestListing({
        customisableDays: true,
        dayPrices: { 1: 0, 2: 0 },
        durationDays: 2,
        listingType: "daily",
        maxAttendees: 1,
        minimumDaysBefore: 0,
        name: "Flexible stay",
      });
      await bookAttendee(fixed, { date: secondDay });
      await bookAttendee(flexible, { date: secondDay });

      const html = await assertPublicHtml(
        `/listings?date=${date}`,
        "Fixed stay",
        "Flexible stay",
      );
      expectOmitsAll(html, [`href="/ticket/${fixed.slug}?date=${date}"`]);
      assertStringIncludes(
        html,
        `href="/ticket/${flexible.slug}?date=${date}"`,
      );
    });

    it("shows no date filter when no daily listings are listed", async () => {
      await enablePublicSite();
      await createTestListing({ maxAttendees: 5, name: "Standard Only" });
      const html = await assertPublicHtml("/listings", "Standard Only");
      expectOmitsAll(html, ["listings-date-filter"]);
    });
  });

  describe("what the page leaves out", () => {
    it("drops a listing taken off sale and one kept off the list", async () => {
      await enablePublicSite();
      const offSale = await createTestListing({ name: "Off Sale Listing" });
      await deactivateTestListing(offSale.id);
      await createTestListing({ hidden: true, name: "Secret Listing" });
      await createTestListing({ name: "Visible Listing" });

      const html = await assertPublicHtml("/listings", "Visible Listing");
      expectOmitsAll(html, ["Off Sale Listing", "Secret Listing"]);
    });

    it("drops a group kept off the list while keeping its member", async () => {
      await enablePublicSite();
      const group = await createTestGroup({
        hidden: true,
        name: "Secret Group",
        slug: "secret-group",
      });
      await createTestListing({
        groupId: group.id,
        maxAttendees: 50,
        name: "Visible Listing In Hidden Group",
      });

      const html = await assertPublicHtml(
        "/listings",
        "Visible Listing In Hidden Group",
      );
      expectOmitsAll(html, ["Secret Group"]);
    });
  });

  describe("group cards", () => {
    it("marks a package unavailable only on its member's full date", async () => {
      await enablePublicSite();
      const date = addDays(testDate(todayInTz("UTC")), 2);
      const pkg = await createTestGroup({
        isPackage: true,
        name: "Weekend Package",
        slug: "weekend-package",
      });
      const packageDaily = await createTestListing({
        groupId: pkg.id,
        listingType: "daily",
        maxAttendees: 1,
        minimumDaysBefore: 0,
        name: "Package Daily",
      });
      await bookAttendee(packageDaily, { date, quantity: 1 });
      await createTestListing({
        maxAttendees: 50,
        name: "Standalone Listing",
      });

      const filtered = await assertPublicHtml(
        `/listings?date=${date}`,
        "Weekend Package",
        "Standalone Listing",
      );
      expectOmitsAll(filtered, [`href="/ticket/${pkg.slug}"`]);
      expect(filtered.indexOf("Unavailable")).toBeLessThan(
        filtered.indexOf("Weekend Package"),
      );

      const otherDate = addDays(testDate(todayInTz("UTC")), 3);
      const available = await assertPublicHtml(
        `/listings?date=${otherDate}`,
        "Weekend Package",
      );
      assertStringIncludes(available, `href="/ticket/${pkg.slug}"`);
    });

    it("shows a group with its description, its way in, and its member", async () => {
      await enablePublicSite();
      const group = await createTestGroup({
        description: "A wonderful summer celebration",
        name: "Summer Festival",
        slug: "summer-festival",
      });
      await createTestListing({
        groupId: group.id,
        maxAttendees: 50,
        name: "Festival Listing",
      });
      await createTestListing({
        maxAttendees: 50,
        name: "Ungrouped Listing",
      });

      await assertPublicHtml(
        "/listings",
        "Summer Festival",
        "A wonderful summer celebration",
        `href="/ticket/${group.slug}"`,
        "Book now",
        // A grouped listing is still sold on its own, so it keeps its own card.
        "Festival Listing",
        "Ungrouped Listing",
      );
    });

    it("heads the bundles with Packages, in name order, above the rest", async () => {
      await enablePublicSite();
      // Two bundles out of alphabetical order prove the name sort runs.
      for (const [name, slug] of [
        ["Zephyr Bundle", "zephyr-bundle"],
        ["Weekend Bundle", "weekend-bundle"],
      ] as const) {
        const bundle = await createTestGroup({
          isPackage: true,
          name,
          slug,
        });
        await createTestListing({
          groupId: bundle.id,
          maxAttendees: 50,
          name: `${name} Listing`,
        });
      }
      const regular = await createTestGroup({
        name: "Regular Group",
        slug: "regular-group",
      });
      await createTestListing({
        groupId: regular.id,
        maxAttendees: 50,
        name: "Regular Listing",
      });

      const html = await assertPublicHtml("/listings", "Weekend Bundle");
      // Where each word lands, or a stop: a word the page never says would
      // otherwise come back as -1, which sorts below everything and leaves
      // the order looking right.
      const wherePageSays = (word: string): number => {
        const at = html.indexOf(word);
        if (at < 0) throw new Error(`The page never says "${word}"`);
        return at;
      };
      const inOrder = [
        "Packages",
        "Weekend Bundle",
        "Zephyr Bundle",
        "All listings",
        "Regular Group",
      ].map(wherePageSays);
      expect(inOrder).toEqual([...inOrder].toSorted((a, b) => a - b));
    });
  });

  describe("a way in that could only fail", () => {
    /** Assert a group's Book link and name are both absent from the page,
     * with a standalone listing keeping the page non-empty so this proves
     * the GROUP was suppressed rather than the page being empty. */
    const expectGroupSuppressed = async (
      group: { slug: string },
      groupName: string,
    ): Promise<void> => {
      await createTestListing({ maxAttendees: 50, name: "Standalone" });
      const html = await assertPublicHtml("/listings", "Standalone");
      expectOmitsAll(html, [`href="/ticket/${group.slug}"`, groupName]);
    };

    it("suppresses a group whose members are all off sale", async () => {
      // Such a group's own page 404s, so a link there could only fail.
      await enablePublicSite();
      const group = await createTestGroup({
        name: "Empty Group",
        slug: "empty-group",
      });
      await expectGroupSuppressed(group, "Empty Group");
    });

    it("suppresses a bundle holding nothing", async () => {
      await enablePublicSite();
      const bundle = await createTestGroup({
        isPackage: true,
        name: "Empty Bundle",
        slug: "empty-bundle",
      });
      await expectGroupSuppressed(bundle, "Empty Bundle");
    });

    /** A bundle of two parts, the second one stuck: with no room left, or
     * taken off sale. A bundle is all or nothing, so either stops it. */
    const bundleWithAStuckPart = async (
      name: string,
      slug: string,
      stuck: "full" | "off sale",
    ) => {
      const bundle = await createTestGroup({ isPackage: true, name, slug });
      // Member names share nothing with the bundle's own name, so asserting
      // the bundle is absent cannot be satisfied by a member instead.
      await createTestListing({
        groupId: bundle.id,
        maxAttendees: 50,
        name: "Tent",
      });
      const second = await createTestListing({
        groupId: bundle.id,
        maxAttendees: stuck === "full" ? 0 : 50,
        name: "Pitch",
      });
      if (stuck === "off sale") await deactivateTestListing(second.id);
      return bundle;
    };

    it("suppresses a bundle whose part has no room left", async () => {
      await enablePublicSite();
      const bundle = await bundleWithAStuckPart(
        "Half Bundle",
        "half-bundle",
        "full",
      );
      await expectGroupSuppressed(bundle, "Half Bundle");
    });

    it("suppresses a bundle whose part is off sale", async () => {
      await enablePublicSite();
      const bundle = await bundleWithAStuckPart(
        "Partial Bundle",
        "partial-bundle",
        "off sale",
      );
      await expectGroupSuppressed(bundle, "Partial Bundle");
    });
  });
});
