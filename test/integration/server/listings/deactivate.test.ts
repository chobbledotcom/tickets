import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getListingWithCount } from "#db/listings/records.ts";
import { testConfirmIdentifierMismatch } from "#test/integration/server/listings/confirm-identifier-mismatch.ts";
import { assertAdminHtml } from "#test-utils/assertions/html.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost, setupListingAndLogin } from "#test-utils/session.ts";

describeWithEnv("server listings > deactivate", { db: true }, () => {
  describe("GET /admin/listing/:id/deactivate", () => {
    it("shows deactivate confirmation page when authenticated", async () => {
      const { listing } = await setupListingAndLogin({
        maxAttendees: 100,
        thankYouUrl: "https://example.com",
      });

      await assertAdminHtml(
        "/admin/listing/1/deactivate",
        "Deactivate Listing",
        "Return a 404",
        'name="confirmIdentifier"',
        "type its name",
        listing.name,
      );
    });
  });
  describe("POST /admin/listing/:id/deactivate", () => {
    it("deactivates listing and redirects", async () => {
      const { listing } = await setupListingAndLogin({
        maxAttendees: 100,
        thankYouUrl: "https://example.com",
      });

      const { response } = await adminFormPost("/admin/listing/1/deactivate", {
        confirmIdentifier: listing.name,
      });
      await expectFlashRedirect(
        "/admin/listing/1",
        "Listing deactivated",
      )(response);

      // Verify listing is now inactive
      const deactivatedListing = await getListingWithCount(1);
      expect(deactivatedListing?.active).toBe(false);
    });

    testConfirmIdentifierMismatch(
      "/admin/listing/1/deactivate",
      "returns error when identifier does not match",
      "Listing name does not match",
    );
  });
});
