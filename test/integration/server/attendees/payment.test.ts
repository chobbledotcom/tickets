import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { moveTickets } from "#db/attendees/update.ts";
import { getNotesFor } from "#db/notes/queries.ts";
import { attendeeNotes } from "#db/notes/target.ts";
import { settings } from "#db/settings.ts";
import { paymentsApi } from "#shared/payments.ts";
import { createRefundableAttendee } from "#test/features/admin/refunds-helpers.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import {
  expectFlashPage,
  firstAttendee,
  refreshPaymentAsStripe,
  setupListingAndAttendee,
} from "#test-utils/attendees/helpers.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookAttendee } from "#test-utils/db-helpers/attendee-payments.ts";
import { dropAttendeeBookings } from "#test-utils/db-helpers/booking-shapes.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { refundBookedOrder } from "#test-utils/ledger.ts";
import { withMocks } from "#test-utils/mocks.ts";
import { adminFormPost, adminGet, testCookie } from "#test-utils/session.ts";

/** A paid listing (`unitPrice: 1000`, 100 spots) — the shared setup for the
 *  "payment details on edit page" tests. */
const paidListing = (
  price = 1000,
): Parameters<typeof createTestListing>[0] => ({
  maxAttendees: 100,
  unitPrice: price,
});

describeWithEnv(
  "server (admin attendees) > attendee payment",
  { db: true },
  () => {
    describe("payment details on edit page", () => {
      it("shows payment details for paid attendee", async () => {
        const listing = await createTestListing(paidListing());
        const attendee = firstAttendee(
          await bookAttendee(listing, {
            email: "paid@example.com",
            name: "Paid User",
            paymentId: "pi_test_123",
            pricePaid: 1000,
            quantity: 1,
          }),
        );
        const response = await adminGet(`/admin/attendees/${attendee.id}`);
        const html = await expectHtmlResponse(
          response,
          200,
          "Payment Details",
          "pi_test_123",
          "Not refunded",
        );
        assert(!html.includes("Refresh payment status"));
      });

      it("does not guess a provider for an untagged payment id", async () => {
        settings.setForTest({
          payment_provider: "sumup",
          sumup_api_key: "configured-sumup-key",
        });
        try {
          const listing = await createTestListing(paidListing());
          const attendee = firstAttendee(
            await bookAttendee(listing, {
              email: "untagged@example.com",
              name: "Untagged Payment",
              paymentId: "pi_untagged_123",
              pricePaid: 1000,
              quantity: 1,
            }),
          );
          const response = await adminGet(`/admin/attendees/${attendee.id}`);
          const html = await expectHtmlResponse(
            response,
            200,
            "pi_untagged_123",
          );
          assert(!html.includes("https://me.sumup.com"));
          assert(!html.includes('target="_blank"'));
        } finally {
          settings.clearTestOverrides();
        }
      });

      it("shows refunded status for refunded attendee", async () => {
        const listing = await createTestListing(paidListing());
        const attendee = firstAttendee(
          await bookAttendee(listing, {
            email: "refunded@example.com",
            name: "Refunded User",
            paymentId: "pi_refunded_123",
            pricePaid: 1000,
            quantity: 1,
          }),
        );
        const { refundBookedOrder } = await import("#test-utils/ledger.ts");
        await refundBookedOrder(attendee.id, listing.id);
        const response = await adminGet(`/admin/attendees/${attendee.id}`);
        await expectHtmlResponse(response, 200, "Refunded");
      });

      it("shows both badges for a checked-in and refunded booking", async () => {
        const listing = await createTestListing(paidListing());
        const attendee = firstAttendee(
          await bookAttendee(listing, {
            email: "both@example.com",
            name: "Both Badges",
            paymentId: "pi_both_123",
            pricePaid: 1000,
            quantity: 1,
          }),
        );
        await moveTickets("admit", [
          { attendeeId: attendee.id, count: 1, listingId: listing.id },
        ]);
        await refundBookedOrder(attendee.id, listing.id);
        const response = await adminGet(`/admin/attendees/${attendee.id}`);
        const html = await response.text();
        expect(response.status).toBe(200);
        // Both badges render, separated by the space between them.
        expectIncludesAll(html, ["Checked in", "Refunded"]);
      });

      it("shows success message when flash cookie present", async () => {
        const { attendee } = await setupListingAndAttendee();
        const cookie = await testCookie();
        await expectFlashPage(
          `/admin/attendees/${attendee.id}`,
          cookie,
          "Payment status is up to date",
        );
      });

      it("does not show payment details for free attendee", async () => {
        const { attendee } = await setupListingAndAttendee({
          email: "free@example.com",
          listing: { maxAttendees: 100 },
          name: "Free User",
        });
        const response = await adminGet(`/admin/attendees/${attendee.id}`);
        expect(response.status).toBe(200);
        const html = await response.text();
        assert(!html.includes("Payment Details"));
      });
    });

    describe("POST /admin/attendees/:attendeeId/refresh-payment", () => {
      it("redirects to edit page when attendee has no payment", async () => {
        const { attendee } = await setupListingAndAttendee();
        const { response } = await adminFormPost(
          `/admin/attendees/${attendee.id}/refresh-payment`,
        );
        expect(response.status).toBe(302);
        await expectFlashRedirect(
          `/admin/attendees/${attendee.id}`,
          "No payment to refresh",
          false,
        )(response);
      });

      it("keeps refresh reachable when attendee has no bookings", async () => {
        const { attendee } = await setupListingAndAttendee();
        await dropAttendeeBookings(attendee.id);
        const { response } = await adminFormPost(
          `/admin/attendees/${attendee.id}/refresh-payment`,
        );
        await expectFlashRedirect(
          `/admin/attendees/${attendee.id}`,
          "No payment to refresh",
          false,
        )(response);
      });

      it("returns error when no payment provider configured", async () => {
        const listing = await createTestListing(paidListing(500));
        const attendee = await createRefundableAttendee(
          listing.id,
          "John Doe",
          "john@example.com",
          "pi_no_provider",
        );
        await withMocks(
          () => stub(paymentsApi, "getConfiguredProvider", () => null),
          async () => {
            const { response } = await adminFormPost(
              `/admin/attendees/${attendee.id}/refresh-payment`,
            );
            expect(response.status).toBe(302);
            expectFlash(
              response,
              "Payment pi_no_provider at stripe could not answer (not_configured).",
              false,
            );
          },
        );
      });

      it("marks as refunded when Stripe reports refund", async () => {
        const listing = await createTestListing(paidListing(500));
        const attendee = await createRefundableAttendee(
          listing.id,
          "John Doe",
          "john@example.com",
          "pi_refresh_refund",
        );
        const { response, refundCheckArgs } = await refreshPaymentAsStripe(
          attendee.id,
          true,
        );
        expect(response.status).toBe(302);
        assertStringIncludes(
          response.headers.get("location") ?? "",
          `/admin/attendees/${attendee.id}`,
        );
        expectFlash(response, expect.stringContaining("refunded"));
        expect(refundCheckArgs).toEqual(["pi_refresh_refund"]);
        // The "no manual refund needed" note belongs to a quantity-0
        // placeholder only. A normal booking has sale legs as well as payment
        // legs, so it must not pick up the placeholder's note.
        const notes = await getNotesFor(
          attendeeNotes(attendee.id),
          await getTestPrivateKey(),
        );
        expect(
          notes.some((note) => note.note.includes("Refund confirmed")),
        ).toBe(false);
      });

      it("surfaces a Stripe refund the ledger could not record", async () => {
        // Stripe reports the payment refunded, but the booking predates the ledger
        // so the reversal finds no clean order to post. Refund status is ledger-only
        // now, so this must surface for a manual adjustment rather than silently
        // succeed and leave the payment looking un-refunded.
        const listing = await createTestListing(paidListing(500));
        const attendee = await createRefundableAttendee(
          listing.id,
          "John Doe",
          "john@example.com",
          "pi_refresh_unrecorded",
          { ledger: "missing" },
        );
        const { response } = await refreshPaymentAsStripe(attendee.id, true);
        expect(response.status).toBe(302);
        expectFlash(
          response,
          "The payment provider sent the refund. It could not be recorded in Money. Fix Money, then refresh payment status. Do not send the refund again.",
          false,
        );
        // The error must not silently flip the payment to refunded: with no
        // ledger reversal posted, the attendee page still shows "Not refunded".
        const page = await adminGet(`/admin/attendees/${attendee.id}`);
        await expectHtmlResponse(page, 200, "Not refunded");
      });

      it("redirects without marking refunded when payment is not refunded", async () => {
        const listing = await createTestListing(paidListing(500));
        const attendee = await createRefundableAttendee(
          listing.id,
          "John Doe",
          "john@example.com",
          "pi_refresh_ok",
        );
        const { response } = await refreshPaymentAsStripe(attendee.id, false);
        expect(response.status).toBe(302);
        assertStringIncludes(
          response.headers.get("location") ?? "",
          `/admin/attendees/${attendee.id}`,
        );
        expectFlash(response, expect.stringContaining("up to date"));
      });
    });
  },
);
