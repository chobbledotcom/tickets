import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getListingWithCount } from "#db/listings/records.ts";
import { assertAdminHtml } from "#test-utils/assertions/html.ts";
import { fetchListingExportCsv } from "#test-utils/assertions/requests.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import {
  createTestListing,
  updateTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { expectOwnEditRefused } from "#test-utils/listing-submits.ts";
import { setupListingAndLogin } from "#test-utils/session.ts";

describeWithEnv("server listings > date and location", { db: true }, () => {
  describe("listing date and location", () => {
    it("creates listing with date and location", async () => {
      const listing = await createTestListing({
        date: "2026-06-15T14:00",
        location: "Village Hall",
      });
      const saved = await getListingWithCount(listing.id);
      expect(saved?.date).toBe("2026-06-15T14:00:00.000Z");
      expect(saved?.location).toBe("Village Hall");
    });

    it("updates listing date and location", async () => {
      const listing = await createTestListing();
      await updateTestListing(listing.id, {
        date: "2026-12-25T18:00",
        location: "Town Centre",
      });
      const updated = await getListingWithCount(listing.id);
      expect(updated?.date).toBe("2026-12-25T18:00:00.000Z");
      expect(updated?.location).toBe("Town Centre");
    });

    it("clears listing date by setting to empty string", async () => {
      const listing = await createTestListing({ date: "2026-06-15T14:00" });
      await updateTestListing(listing.id, { date: "" });
      const updated = await getListingWithCount(listing.id);
      expect(updated?.date).toBe("");
    });

    it("admin detail page shows Listing Date and Location when set", async () => {
      const { listing } = await setupListingAndLogin({
        date: "2026-06-15T14:00",
        location: "Village Hall",
      });
      await assertAdminHtml(
        `/admin/listing/${listing.id}`,
        "Listing Date",
        "Monday 15 June 2026 at 14:00 UTC",
        "<dt>Location</dt>",
        "Village Hall",
      );
    });

    it("admin detail page hides Listing Date and Location when empty", async () => {
      const { listing } = await setupListingAndLogin();
      const html = await assertAdminHtml(`/admin/listing/${listing.id}`);
      assert(!html.includes("Listing Date"));
      assert(!html.includes("<dt>Location</dt>"));
    });

    it("admin edit page pre-fills date as split inputs", async () => {
      const { listing } = await setupListingAndLogin({
        date: "2026-06-15T14:00",
      });
      await assertAdminHtml(
        `/admin/listing/${listing.id}/edit`,
        'value="2026-06-15"',
        'value="14:00"',
      );
    });

    it("admin edit page pre-fills location", async () => {
      const { listing } = await setupListingAndLogin({
        location: "Village Hall",
      });
      await assertAdminHtml(
        `/admin/listing/${listing.id}/edit`,
        'value="Village Hall"',
      );
    });

    it("CSV export includes Listing Date and Listing Location columns", async () => {
      const { listing } = await setupListingAndLogin({
        date: "2026-06-15T14:00",
        location: "Village Hall",
      });
      await createTestAttendee(
        listing.id,
        listing.slug,
        "Alice",
        "alice@test.com",
      );
      await assertAdminHtml(
        `/admin/listing/${listing.id}/export`,
        "Listing Date",
        "Listing Location",
        "Village Hall",
      );
    });

    it("CSV export omits Listing Date and Listing Location when empty", async () => {
      const { listing, cookie } = await setupListingAndLogin();
      await createTestAttendee(listing.id, listing.slug, "Bob", "bob@test.com");
      const csv = await fetchListingExportCsv(listing.id, cookie);
      assert(!csv.includes("Listing Date"));
      assert(!csv.includes("Listing Location"));
    });

    it("rejects invalid listing date on edit", async () => {
      await expectOwnEditRefused(
        {
          dateDate: "not-a-date",
          dateTime: "99:99",
        },
        "Please enter a valid date and time",
      );
    });
  });
});
