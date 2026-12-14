import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getListingWithCount } from "#db/listings/records.ts";
import { testConfirmIdentifierMismatch } from "#test/integration/server/listings/confirm-identifier-mismatch.ts";
import { assertAdminHtml } from "#test-utils/assertions/html.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { deactivateTestListing } from "#test-utils/db-helpers/listings.ts";
import { adminFormPost, setupListingAndLogin } from "#test-utils/session.ts";

describeWithEnv("server listings > reactivate", { db: true }, () => {
  describe("GET /admin/listing/:id/reactivate", () => {
    it("shows reactivate confirmation page when authenticated", async () => {
      const { listing } = await setupListingAndLogin({
        maxAttendees: 100,
        thankYouUrl: "https://example.com",
      });
      // Deactivate the listing first
      await deactivateTestListing(listing.id);

      await assertAdminHtml(
        "/admin/listing/1/reactivate",
        "Reactivate Listing",
        "available for sale again",
        'name="confirmIdentifier"',
        "type its name",
      );
    });
  });
  describe("POST /admin/listing/:id/reactivate", () => {
    it("reactivates listing and redirects", async () => {
      const { listing } = await setupListingAndLogin({
        maxAttendees: 100,
        thankYouUrl: "https://example.com",
      });
      // Deactivate the listing first
      await deactivateTestListing(listing.id);

      const { response } = await adminFormPost("/admin/listing/1/reactivate", {
        confirmIdentifier: listing.name,
      });
      await expectFlashRedirect(
        "/admin/listing/1",
        "Listing reactivated",
      )(response);

      // Verify listing is now active
      const activeListing = await getListingWithCount(1);
      expect(activeListing?.active).toBe(true);
    });

    testConfirmIdentifierMismatch(
      "/admin/listing/1/reactivate",
      "returns error when name does not match",
      "Listing name does not match",
      (listingId) => deactivateTestListing(listingId),
    );
  });
});
