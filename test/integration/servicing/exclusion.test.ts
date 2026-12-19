/**
 * Servicing §7 — exclusion from customer surfaces.
 *
 * Every admin/customer reader that lists "attendees" must exclude
 * `kind='servicing'` rows: the attendees browser, the dashboard "newest"
 * feed, bulk-email recipient resolution, the per-listing attendee table,
 * CSV export, refund-all / check-in counts, and merge candidate lookups.
 * Servicing holds consume capacity (§2) but never appear as people.
 *
 * Implementation contract (test-first):
 *   - The shared readers (`getAttendeesPage`, `newestAttendeesPart`,
 *     `getAllAttendeePiiBlobs`, `getAttendeePiiBlobsForListings`,
 *     `getListingWithAttendeesRaw`, `getAttendeesByTokens`) add a
 *     `kind = 'attendee'` predicate; a sibling servicing reader returns only
 *     servicing rows.
 */
import { assert, assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { SERVICING_KIND } from "#db/attendees/kind.ts";
import {
  getAllAttendeePiiBlobs,
  getAttendeePiiBlobsForListings,
} from "#db/attendees/pii.ts";
import {
  attendeeLinksPart,
  BROWSING_FIELDS,
  type BrowsingAttendee,
  getAttendeesPage,
  newestAttendeesPart,
} from "#db/attendees/queries.ts";
import { getAttendeesByTokens } from "#db/attendees/tokens.ts";
import { getListingWithAttendeesRaw } from "#db/listings/attendees.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestAttendeeDirect,
  getAttendeesRaw,
} from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { createServicingHold, renderAdminPage } from "#test-utils/servicing.ts";

const REAL_NAME = "Real Person";
const REAL_EMAIL = "real@example.com";
const HOLD_NAME = "Boiler Service";

/** Create a listing with one real attendee + one servicing hold — the mixed
 *  audience every exclusion assertion contrasts against. */
const createMixedAudience = async () => {
  const listing = await createTestListing({ maxAttendees: 10, name: "L" });
  await createTestAttendeeDirect(listing.id, REAL_NAME, REAL_EMAIL);
  const { id, ticketToken } = await createServicingHold({
    listing: { name: "L" },
  });
  return { holdId: id, listing, ticketToken };
};

const decryptNames = async (rows: BrowsingAttendee[]): Promise<string[]> => {
  const { decryptAttendees } = await import("#db/attendees/pii.ts");
  const pk = await getTestPrivateKey();
  return (await decryptAttendees(rows, pk)).map((a) => a.name);
};

describeWithEnv(
  "servicing §7 — exclusion from customer surfaces",
  { db: true },
  () => {
    it("the attendees browser excludes servicing (kind predicate on getAttendeesPage)", async () => {
      await createMixedAudience();
      const page = await getAttendeesPage({
        fields: BROWSING_FIELDS,
        listingIds: null,
        page: 0,
        sort: "newest",
      });
      const names = await decryptNames(page.rows);
      assertArrayIncludes(names, [REAL_NAME]);
      assert(!names.includes(HOLD_NAME));
    });

    it("the dashboard 'newest attendees' feed excludes servicing", async () => {
      const { listing } = await createMixedAudience();
      const { attendee: newest } = await createTestAttendeeDirect(
        listing.id,
        "Newest Real",
        "newest@example.com",
      );
      const newestRows = await readTestPart(newestAttendeesPart(10));
      const ids = newestRows.map((a) => a.id);
      assertArrayIncludes(ids, [newest.id]);
      const { kinds } = await readTestPart(
        attendeeLinksPart(ids, getTestPrivateKey),
      );
      expect([...kinds.values()]).not.toContain(SERVICING_KIND);
    });

    it("bulk-email targets exclude servicing (all + per-listing)", async () => {
      const { listing } = await createMixedAudience();
      expect((await getAllAttendeePiiBlobs()).length).toBe(1);
      expect((await getAttendeePiiBlobsForListings([listing.id])).length).toBe(
        1,
      );
    });

    it("the per-listing attendee table excludes servicing (getListingWithAttendeesRaw)", async () => {
      const { holdId, listing } = await createMixedAudience();
      const result = await getListingWithAttendeesRaw(listing.id);
      expect(result?.attendeesRaw.some((a) => a.id === holdId)).toBe(false);
      expect(result?.attendeesRaw.length).toBe(1);
    });

    it("raw per-listing attendee reads exclude servicing", async () => {
      const { holdId, listing } = await createMixedAudience();
      const rows = await getAttendeesRaw(listing.id);
      expect(rows.some((a) => a.id === holdId)).toBe(false);
      expect(rows.length).toBe(1);
    });

    it("CSV export excludes servicing (shares the listing attendee reader)", async () => {
      const { listing } = await createMixedAudience();
      const body = await renderAdminPage(
        `/admin/listing/${listing.id}/attendees.csv`,
      );
      const rows = body.trim().split("\n");
      expect(rows.length).toBe(2);
      assertStringIncludes(body, REAL_NAME);
      assert(!body.includes(HOLD_NAME));
    });

    it("refund-all and check-in counts exclude servicing (no real line ⇒ no action)", async () => {
      // A servicing hold on a listing with zero real attendees yields no
      // refundable / checkable rows (the readers feed getListingWithAttendeesRaw).
      const listing = await createTestListing({ maxAttendees: 10, name: "L" });
      await createServicingHold({ listing: { name: "L" } });
      const result = await getListingWithAttendeesRaw(listing.id);
      expect(result?.attendeesRaw.length).toBe(0);
    });

    it("attendee merge candidate lookup excludes servicing (token resolves to null)", async () => {
      const { ticketToken } = await createServicingHold();
      const [resolved] = await getAttendeesByTokens([ticketToken]);
      expect(resolved).toBeNull();
    });
  },
);
