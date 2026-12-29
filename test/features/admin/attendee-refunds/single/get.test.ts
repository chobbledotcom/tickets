import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { checkAdminPage } from "#test/blackbox/admin-reads/shop.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  setBookingLineQuantity,
  setupRefundTest,
} from "#test/features/admin/refunds-helpers.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { assertAdminHtml } from "#test-utils/assertions/html.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { attendeeWithoutBookings } from "#test-utils/db-helpers/booking-shapes.ts";
import { attendeeWithoutPayment } from "#test-utils/db-helpers/listing-attendee.ts";
import { refundUrl } from "#test-utils/refund-routes.ts";
import { setupListingAndLogin, testCookie } from "#test-utils/session.ts";

describeWithEnv("server (admin refunds)", { db: true }, () => {
  describe("GET /admin/listing/:listingId/attendee/:attendeeId/refund", () => {
    it("returns 404 for non-existent attendee", async () => {
      const { cookie } = await setupListingAndLogin({ maxAttendees: 100 });
      const response = await awaitTestRequest(refundUrl(999), { cookie });
      expect(response.status).toBe(404);
    });

    it("returns 404 for an orphan attendee with no home listing", async () => {
      // The attendee-scoped route loads the attendee's home listing; an
      // attendee whose bookings are all gone has none, so the action 404s.
      const { attendee } = await attendeeWithoutBookings("John Doe");
      const response = await awaitTestRequest(refundUrl(attendee.id), {
        cookie: await testCookie(),
      });
      expect(response.status).toBe(404);
    });

    it("shows error when attendee has no payment", async () => {
      const attendee = await attendeeWithoutPayment();

      const response = await awaitTestRequest(refundUrl(attendee.id), {
        cookie: await testCookie(),
      });
      await expectHtmlResponse(response, 400, "no payment to refund");
    });

    it("shows refund confirmation page for paid attendee", async () => {
      const ctx = await setupRefundTest("pi_test_123");
      const check = checkAdminPage(createApp(inProcess, ctx.cookie));
      const path = refundUrl(ctx.attendee.id);
      const html = await check(
        path,
        2,
        "Refund Customer",
        "John Doe",
        "type their name",
        "£5",
        'name="confirmIdentifier"',
      );
      expect(html).toContain(`action="${path}"`);
    });

    it("shows no-payment error when the attendee has no active booking line", async () => {
      const ctx = await setupRefundTest("pi_no_quantity_get");
      await setBookingLineQuantity(ctx.attendee.id, ctx.listing.id, 0);

      const response = await awaitTestRequest(refundUrl(ctx.attendee.id), {
        cookie: ctx.cookie,
      });

      await expectHtmlResponse(response, 400, "no payment to refund");
    });

    it("includes returnUrl as hidden field when provided", async () => {
      const ctx = await setupRefundTest("pi_test_return");
      const url = `${refundUrl(ctx.attendee.id)}?return_url=${encodeURIComponent(
        "/admin/calendar#attendees",
      )}`;
      await assertAdminHtml(
        url,
        'name="returnUrl"',
        "/admin/calendar#attendees",
      );
    });
  });
});
