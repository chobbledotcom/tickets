/**
 * Loading a listing for its admin page: the gating flags the page reads before
 * rendering, and what the roster and activity panels put on screen.
 */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { createSystemNote } from "#db/notes/queries.ts";
import { attendeeNotes } from "#db/notes/target.ts";
import { sql } from "#db/sql.ts";
import type { PageCtx } from "#routes/admin/entity-pages.ts";
import {
  listingHasEmailableAttendees,
  loadListingActivity,
  loadListingActivityPreview,
  loadListingForPage,
  loadListingOverviewPanel,
  loadListingRosterPanel,
} from "#routes/admin/listing-page-data.ts";
import type { AuthSession } from "#routes/auth.ts";
import { makeImage } from "#test-utils/admin-images.ts";
import { surfaceCtx } from "#test-utils/admin-surface.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withTestSession } from "#test-utils/session.ts";
import { useFeatures } from "#test-utils/settings.ts";

const SESSION: AuthSession = {
  adminLevel: "owner",
  token: "t",
  userId: 1,
  wrappedDataKey: null,
};

const ctxWith = (query = ""): PageCtx => ({
  activeTabSlug: "edit",
  baseUrl: "https://example.test",
  query: new URLSearchParams(query),
  returnUrl: "/admin/listings/1",
  session: SESSION,
  surface: surfaceCtx(SESSION.adminLevel, false),
  tabHref: (slug: string) => `/admin/listings/1/${slug}`,
});

/** The overview panel's markup for a listing, as the tab would render it. */
const overviewHtml = async (
  listingId: number,
  surface = surfaceCtx("owner", false),
): Promise<string> =>
  await withTestSession(async () =>
    String(await loadListingOverviewPanel(await loaded(listingId), surface)),
  );

const loaded = async (id: number) => {
  const listing = await loadListingForPage(id);
  if (!listing) throw new Error(`no listing ${id}`);
  return listing;
};

describeWithEnv("loading a listing's admin page", { db: true }, () => {
  describe("finding the listing", () => {
    it("is nothing at all for an id that does not exist", async () => {
      expect(await loadListingForPage(999_999)).toBeNull();
    });

    it("carries the listing it found", async () => {
      const listing = await createTestListing({ name: "Summer Fete" });
      const found = await loaded(listing.id);
      expect(found.listing.id).toBe(listing.id);
      expect(found.listing.name).toBe("Summer Fete");
    });

    it("a standalone listing's own page is available", async () => {
      const listing = await createTestListing({});
      expect((await loaded(listing.id)).publicPage).toBe("available");
    });

    it("leaves the emailable flag off until the actions tab asks", async () => {
      // The decrypt behind it is deferred, so loading must not pay for it.
      const listing = await createTestListing({});
      expect((await loaded(listing.id)).hasEmailableAttendees).toBe(false);
    });
  });

  describe("whether anyone can be emailed", () => {
    it("no, when the listing has no attendees", async () => {
      const listing = await createTestListing({});
      const can = await withTestSession(() =>
        listingHasEmailableAttendees(listing.id),
      );
      expect(can).toBe(false);
    });

    it("yes, once an attendee with an email has booked", async () => {
      const listing = await createTestListing({});
      await createTestAttendee(
        listing.id,
        listing.slug,
        "Ada",
        "ada@example.com",
      );
      const can = await withTestSession(() =>
        listingHasEmailableAttendees(listing.id),
      );
      expect(can).toBe(true);
    });
  });

  describe("the roster panel", () => {
    /** One booked listing, rendered through the roster tab's query. */
    const rosterFor = async (query = ""): Promise<string> => {
      const listing = await createTestListing({});
      await createTestAttendee(
        listing.id,
        listing.slug,
        "Ada Lovelace",
        "ada@example.com",
      );
      return await withTestSession(async () =>
        String(
          await loadListingRosterPanel(
            await loaded(listing.id),
            ctxWith(query),
          ),
        ),
      );
    };

    it("lists an attendee who booked", async () => {
      assertStringIncludes(await rosterFor(), "Ada Lovelace");
    });

    it("ignores a chosen day on a listing not booked by the day", async () => {
      assertStringIncludes(await rosterFor("date=2026-08-03"), "Ada Lovelace");
    });

    it("resolves a summary note's img#N reference", async () => {
      const listing = await createTestListing({});
      const attendee = await createTestAttendee(
        listing.id,
        listing.slug,
        "Roster Person",
        "roster@example.com",
      );
      const image = await makeImage("RosterPoster");
      await withTestSession(() =>
        createSystemNote(
          attendeeNotes(attendee.id),
          `Welcomed. ![RosterPoster](img#${image.id})`,
        ),
      );

      const html = await withTestSession(async () =>
        String(
          await loadListingRosterPanel(await loaded(listing.id), ctxWith()),
        ),
      );
      assertStringIncludes(
        html,
        `<img src="/image/${image.filename}" alt="RosterPoster">`,
      );
      assert(!html.includes("img#"));
    });
  });

  describe("the overview panel", () => {
    it("names the listing", async () => {
      const listing = await createTestListing({ name: "Winter Show" });
      const html = await overviewHtml(listing.id);
      assertStringIncludes(html, "Winter Show");
    });

    it("links this listing's own ledger for someone who may see the money", async () => {
      const listing = await createTestListing({});
      const html = await overviewHtml(
        listing.id,
        surfaceCtx("owner", false, "money"),
      );
      assertStringIncludes(html, `/admin/ledger?listing=${listing.id}`);
    });

    it("keeps the ledger away from someone who may not", async () => {
      const listing = await createTestListing({});
      const html = await overviewHtml(
        listing.id,
        surfaceCtx("manager", false, "money"),
      );
      assert(!html.includes("/admin/ledger"));
    });

    it("keeps the ledger link off an owner's page when Money is off", async () => {
      const listing = await createTestListing({});
      const html = await overviewHtml(listing.id);
      assert(!html.includes("/admin/ledger"));
    });
  });

  describe("the activity log", () => {
    it("records the listing being created", async () => {
      const listing = await createTestListing({ name: "Logged Listing" });
      const found = await loaded(listing.id);
      const entries = await withTestSession(() => loadListingActivity(found));
      expect(entries.length).toBeGreaterThan(0);
    });

    it("the preview shows the same story, just shorter", async () => {
      const listing = await createTestListing({});
      const found = await loaded(listing.id);
      const [preview, full] = await withTestSession(async () => [
        await loadListingActivityPreview(found),
        await loadListingActivity(found),
      ]);
      expect(preview.length).toBeLessThanOrEqual(full.length);
    });
  });

  describe("the activity preview", () => {
    it("stops at five entries however long the full log is", async () => {
      const listing = await createTestListing({});
      // Every booking writes activity, so this takes the log well past five.
      for (let index = 0; index < 7; index++) {
        await createTestAttendee(
          listing.id,
          listing.slug,
          `Guest ${index}`,
          `guest${index}@example.com`,
        );
      }
      const found = await loaded(listing.id);
      const [preview, full] = await withTestSession(async () => [
        await loadListingActivityPreview(found),
        await loadListingActivity(found),
      ]);
      expect(full.length).toBeGreaterThan(5);
      expect(preview.length).toBe(5);
    });
  });

  describe("a listing offered under a parent", () => {
    it("has no public page of its own", async () => {
      const parent = await createTestListing({ name: "The Package" });
      const child = await createTestListing({ name: "The Member" });
      const { listingChildren } = await import("#db/listing-parents.ts");
      await listingChildren.setIds(parent.id, [child.id]);

      expect((await loaded(child.id)).publicPage).toBe("child");
    });

    it("names its children on the parent's roster", async () => {
      const parent = await createTestListing({ name: "The Package" });
      const child = await createTestListing({ name: "Distinctive Child" });
      const { listingChildren } = await import("#db/listing-parents.ts");
      await listingChildren.setIds(parent.id, [child.id]);

      const html = await withTestSession(async () =>
        String(
          await loadListingRosterPanel(await loaded(parent.id), ctxWith()),
        ),
      );
      assertStringIncludes(html, "Distinctive Child");
    });
  });

  describe("a listing booked by the day", () => {
    it("offers the days its attendees actually booked", async () => {
      const { createDailyTestListing, bookableStartDates } = await import(
        "#test-utils/db-helpers/listings.ts"
      );
      const listing = await createDailyTestListing({});
      const day = (await bookableStartDates(listing.id))[0];
      if (day === undefined) throw new Error("the listing has no bookable day");
      // Book the day directly, since the roster's date options come from the
      // dates on the booking rows.
      const { attendeesApi } = await import("#db/attendees/api.ts");
      const booked = await attendeesApi.createAttendeeAtomic({
        bookings: [{ date: day, listingId: listing.id, quantity: 1 }],
        email: "day@example.com",
        name: "Day Booker",
        source: "public",
      });
      if (!booked.success) throw new Error("could not book the day");

      const html = await withTestSession(async () =>
        String(
          await loadListingRosterPanel(await loaded(listing.id), ctxWith()),
        ),
      );
      // The date picker only appears when the booked days were collected, so
      // its presence is the assertion — the attendee row below prints the same
      // date either way.
      assertStringIncludes(html, "All dates");
    });
  });

  describe("notes written about a listing's attendees", () => {
    it("name whoever they are about", async () => {
      const listing = await createTestListing({});
      const attendee = await createTestAttendee(
        listing.id,
        listing.slug,
        "Noted Person",
        "noted@example.com",
      );
      await withTestSession(() =>
        createSystemNote(attendeeNotes(attendee.id), "Called about parking"),
      );

      const html = await overviewHtml(listing.id);
      expectIncludesAll(html, ["Called about parking", "Noted Person"]);
    });

    it("resolve a note's img#N reference on the overview", async () => {
      const listing = await createTestListing({});
      const attendee = await createTestAttendee(
        listing.id,
        listing.slug,
        "Noted Person",
        "noted-poster@example.com",
      );
      const image = await makeImage("OverviewPoster");
      await withTestSession(() =>
        createSystemNote(
          attendeeNotes(attendee.id),
          `Called about parking. ![OverviewPoster](img#${image.id})`,
        ),
      );

      const html = await overviewHtml(listing.id);
      assertStringIncludes(
        html,
        `<img src="/image/${image.filename}" alt="OverviewPoster">`,
      );
      assert(!html.includes("img#"));
    });
  });

  describe("the answers summary", () => {
    useFeatures("questions");
    /** A question every listing asks, with one answer to count. */
    const askEveryone = async (text: string): Promise<void> => {
      const { addAnswer, createQuestion } = await import(
        "#test-utils/questions/helpers.ts"
      );
      const questionId = await createQuestion(text);
      await addAnswer(questionId, "Blue");
      const { getDb } = await import("#db/client.ts");
      await getDb().execute(
        sql`UPDATE questions SET assign_all = 1 WHERE id = ${questionId}`,
      );
    };

    it("names each question the listing asks", async () => {
      await askEveryone("Favourite colour");
      const listing = await createTestListing({});
      const html = await overviewHtml(listing.id);
      assertStringIncludes(html, "Favourite colour");
    });

    it("is left out entirely for a listing that asks nothing", async () => {
      const listing = await createTestListing({});
      const html = await overviewHtml(listing.id);
      assert(!html.includes("Favourite colour"));
    });
  });
});
