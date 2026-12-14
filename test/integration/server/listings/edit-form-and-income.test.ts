import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  getListingWithCount,
  invalidateListingsCache,
} from "#db/listings/records.ts";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import { assertAdminHtml } from "#test-utils/assertions/html.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { postListingSale } from "#test-utils/ledger.ts";
import {
  adminFormPost,
  adminGet,
  setupListingAndLogin,
} from "#test-utils/session.ts";

describeWithEnv("server listings > edit form and income", { db: true }, () => {
  describe("GET /admin/listing/:id/edit", () => {
    it("shows edit form when authenticated", async () => {
      const { listing } = await setupListingAndLogin({
        maxAttendees: 100,
        name: "Test Listing",
        thankYouUrl: "https://example.com/thanks",
        unitPrice: 1500,
      });

      await assertAdminHtml(
        "/admin/listing/1/edit",
        'action="/admin/listing/1/edit"',
        'value="Test Listing"',
        'value="100"',
        'value="15.00"',
        'value="https://example.com/thanks"',
        `value="${listing.slug}"`,
        "Slug",
      );
    });

    it("shows the income-correction form with its Money warning", async () => {
      await setupListingAndLogin({
        maxAttendees: 100,
        thankYouUrl: "https://example.com",
      });
      const response = await adminGet("/admin/listing/1/edit");
      const html = await response.text();
      // The dedicated money-correction section, separate from the counts override.
      expectIncludesAll(html, [
        "Adjust income",
        'action="/admin/listing/1/income"',
        'name="income"',
        "This adds a correction to Money.",
      ]);
    });
  });
  describe("POST /admin/listing/:id/income", () => {
    it("posts a writeoff correction that raises the projected income", async () => {
      const listing = await createTestListing({
        maxAttendees: 100,
        thankYouUrl: "https://example.com",
      });
      // Seed £15 of gross income, then correct it up to £25 (major units).
      await postListingSale({
        attendeeId: 1,
        gross: 1500,
        listingId: listing.id,
      });
      const { response } = await adminFormPost(
        `/admin/listing/${listing.id}/income`,
        { income: "25.00" },
      );
      await expectFlashRedirect(
        `/admin/listing/${listing.id}/edit`,
        "Listing income corrected.",
      )(response);

      invalidateListingsCache();
      const updated = await getListingWithCount(listing.id);
      expect(updated?.income).toBe(2500);
    });

    it("posts a writeoff correction that lowers the projected income", async () => {
      const listing = await createTestListing({
        maxAttendees: 100,
        thankYouUrl: "https://example.com",
      });
      await postListingSale({
        attendeeId: 1,
        gross: 4000,
        listingId: listing.id,
      });
      const { response } = await adminFormPost(
        `/admin/listing/${listing.id}/income`,
        { income: "10.00" },
      );
      await expectFlashRedirect(
        `/admin/listing/${listing.id}/edit`,
        "Listing income corrected.",
      )(response);

      invalidateListingsCache();
      const updated = await getListingWithCount(listing.id);
      expect(updated?.income).toBe(1000);
    });

    it("logs a neutral activity message without the raw figure", async () => {
      const listing = await createTestListing({
        maxAttendees: 100,
        name: "Gala",
        thankYouUrl: "https://example.com",
      });
      await adminFormPost(`/admin/listing/${listing.id}/income`, {
        income: "12.34",
      });
      const log = await getAllActivityLog(10);
      const entry = log.find((e) => e.message.includes("income adjusted"));
      expect(entry?.message).toBe("Listing 'Gala' income adjusted");
      // The raw corrected figure is not logged verbatim.
      assert(!entry!.message.includes("12.34"));
    });

    it("rejects a blank amount with an error flash", async () => {
      const listing = await createTestListing({
        maxAttendees: 100,
        thankYouUrl: "https://example.com",
      });
      const { response } = await adminFormPost(
        `/admin/listing/${listing.id}/income`,
        { income: "" },
      );
      await expectFlashRedirect(
        `/admin/listing/${listing.id}/edit`,
        "Enter a valid amount",
        false,
      )(response);
    });

    it("rejects a non-numeric amount with an error flash", async () => {
      const listing = await createTestListing({
        maxAttendees: 100,
        thankYouUrl: "https://example.com",
      });
      const { response } = await adminFormPost(
        `/admin/listing/${listing.id}/income`,
        { income: "abc" },
      );
      await expectFlashRedirect(
        `/admin/listing/${listing.id}/edit`,
        "Enter a valid amount",
        false,
      )(response);
    });
  });
});
