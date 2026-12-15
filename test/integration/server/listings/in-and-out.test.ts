import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { assertAdminHtml } from "#test-utils/assertions/html.ts";
import { testRequiresAuth } from "#test-utils/assertions/requests.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import {
  adminFormPost,
  adminGet,
  setupListingAndLogin,
} from "#test-utils/session.ts";

describeWithEnv("server listings > check-in filter", { db: true }, () => {
  /** Creates a listing with one checked-in and one checked-out attendee —
   *  the shared fixture behind the /in and /out filter tests below. */
  const setupListingWithCheckedInAndOutAttendees = async () => {
    const { listing, cookie } = await setupListingAndLogin({
      maxAttendees: 100,
      thankYouUrl: "https://example.com",
    });
    const checkedInAttendee = await createTestAttendee(
      listing.id,
      listing.slug,
      "Checked In User",
      "in@example.com",
    );
    await createTestAttendee(
      listing.id,
      listing.slug,
      "Not Checked User",
      "out@example.com",
    );

    // Check in the first attendee
    await adminFormPost(
      `/admin/listing/${listing.id}/attendee/${checkedInAttendee.id}/checkin`,
      { checkIn: "true", quantity: "1" },
    );

    return { cookie, listing };
  };

  for (const tab of ["in", "out"]) {
    describe(`GET /admin/listing/:id/${tab}`, () => {
      testRequiresAuth(`/admin/listing/1/${tab}`);

      it("returns 404 for non-existent listing", async () => {
        const response = await adminGet(`/admin/listing/999/${tab}`);
        expect(response.status).toBe(404);
      });
    });
  }

  describe("the checked-in filter", () => {
    it("shows only checked-in attendees", async () => {
      const { listing } = await setupListingWithCheckedInAndOutAttendees();

      const html = await assertAdminHtml(
        `/admin/listing/${listing.id}/attendees?filter=in`,
        "Checked In User",
        "<strong><u>Checked In</u></strong>",
      );
      assert(!html.includes("Not Checked User"));
    });
  });
  describe("the checked-out filter", () => {
    it("shows only checked-out attendees", async () => {
      const { listing, cookie } =
        await setupListingWithCheckedInAndOutAttendees();

      const response = await awaitTestRequest(
        `/admin/listing/${listing.id}/attendees?filter=out`,
        {
          cookie: cookie,
        },
      );
      expect(response.status).toBe(200);
      const html = await response.text();
      assert(!html.includes("Checked In User"));
      expectIncludesAll(html, [
        "Not Checked User",
        "<strong><u>Checked Out</u></strong>",
      ]);
    });
  });
});
