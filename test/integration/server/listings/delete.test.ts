import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getListingWithCount } from "#db/listings/records.ts";
import { handleRequest } from "#routes";
import { assertAdminHtml } from "#test-utils/assertions/html.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestAttendee,
  getAttendeesRaw,
} from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  adminFormPost,
  setupListingAndLogin,
  testCookie,
  testCsrfToken,
} from "#test-utils/session.ts";

describeWithEnv("server listings > delete", { db: true }, () => {
  describe("GET /admin/listing/:id/delete", () => {
    it("shows delete confirmation page when authenticated", async () => {
      const { listing } = await setupListingAndLogin({
        maxAttendees: 100,
        name: "Test Listing",
        thankYouUrl: "https://example.com",
      });

      await assertAdminHtml(
        "/admin/listing/1/delete",
        "Delete Listing",
        listing.name,
        "type its name",
      );
    });
  });
  describe("POST /admin/listing/:id/delete", () => {
    it("deletes listing with matching identifier (case insensitive)", async () => {
      await setupListingAndLogin({
        maxAttendees: 100,
        name: "Test Listing",
        thankYouUrl: "https://example.com",
      });

      const { response } = await adminFormPost("/admin/listing/1/delete", {
        confirmIdentifier: "TEST LISTING", // uppercase (case insensitive)
      });
      await expectFlashRedirect("/admin", "Listing deleted")(response);

      // Verify listing was deleted
      const deletedListing = await getListingWithCount(1);
      expect(deletedListing).toBeNull();
    });

    it("deletes listing with matching identifier (trimmed)", async () => {
      await setupListingAndLogin({
        maxAttendees: 100,
        name: "Test Listing",
        thankYouUrl: "https://example.com",
      });

      const { response } = await adminFormPost("/admin/listing/1/delete", {
        confirmIdentifier: "  Test Listing  ", // with spaces
      });
      await expectFlashRedirect("/admin", "Listing deleted")(response);
    });

    it("deletes the listing and unlinks its attendees", async () => {
      const { listing } = await setupListingAndLogin({
        maxAttendees: 100,
        name: "Test Listing",
        thankYouUrl: "https://example.com",
      });
      await createTestAttendee(
        listing.id,
        listing.slug,
        "John Doe",
        "john@example.com",
      );
      await createTestAttendee(
        listing.id,
        listing.slug,
        "Jane Doe",
        "jane@example.com",
      );

      const { response } = await adminFormPost(
        `/admin/listing/${listing.id}/delete`,
        { confirmIdentifier: listing.name },
      );
      expect(response.status).toBe(303);

      // The listing is gone and no attendees remain linked to it (the attendee
      // rows themselves are orphaned, not purged).
      const deleted = await getListingWithCount(listing.id);
      expect(deleted).toBeNull();

      const attendees = await getAttendeesRaw(listing.id);
      expect(attendees).toEqual([]);
    });

    it("skips identifier verification when verify_identifier=false (for API users)", async () => {
      await createTestListing({
        maxAttendees: 50,
        name: "API Listing",
        thankYouUrl: "https://example.com",
      });

      // Delete with verify_identifier=false - no need for confirm_identifier
      const { response } = await adminFormPost(
        "/admin/listing/1/delete?verify_identifier=false",
      );
      expect(response.status).toBe(303);

      // Verify listing was deleted
      const listing = await getListingWithCount(1);
      expect(listing).toBeNull();
    });
  });
  describe("DELETE /admin/listing/:id/delete", () => {
    it("deletes listing using DELETE method", async () => {
      await createTestListing({
        maxAttendees: 50,
        name: "Delete Method Test",
        thankYouUrl: "https://example.com",
      });

      // Use DELETE method with verify_identifier=false
      const response = await handleRequest(
        new Request(
          "http://localhost/admin/listing/1/delete?verify_identifier=false",
          {
            body: new URLSearchParams({
              csrfToken: await testCsrfToken(),
            }).toString(),
            headers: {
              "content-type": "application/x-www-form-urlencoded",
              cookie: await testCookie(),
              host: "localhost",
            },
            method: "DELETE",
          },
        ),
      );
      expect(response.status).toBe(303);

      // Verify listing was deleted
      const listing = await getListingWithCount(1);
      expect(listing).toBeNull();
    });
  });
});
