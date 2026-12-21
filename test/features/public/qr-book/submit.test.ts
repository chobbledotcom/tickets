import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { bookingError } from "#booking/form.ts";
import { toMinorUnits } from "#shared/currency.ts";
import { buildQrBookPayload, signQrBookToken } from "#shared/qr-token.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import {
  expectMissingCsrfRejected,
  extractCsrfToken,
  extractInputValue,
  hasSelectedOption,
  submitTicketForm,
} from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { getAttendeesRaw } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { setupStripe } from "#test-utils/settings.ts";
import {
  bookToken,
  expectStripeCheckoutAtPrice,
  withStripe,
} from "./helpers.ts";

describeWithEnv("QR booking submission", { db: true }, () => {
  describe("price override", () => {
    it("uses the signed price for a fixed-price listing", async () => {
      await setupStripe();
      const listing = await createTestListing({
        fields: "email",
        maxAttendees: 10,
        unitPrice: 500,
      });
      const overridePrice = toMinorUnits(12.5);
      const token = await signQrBookToken(
        listing.slug,
        buildQrBookPayload({ name: "Ada", value: overridePrice }),
      );
      await withStripe(async (stripe) => {
        const response = await submitTicketForm(listing.slug, {
          [`quantity${listing.id}`]: "1",
          email: "ada@example.com",
          name: "Ada",
          qrToken: token,
        });
        expectStripeCheckoutAtPrice(response, stripe, overridePrice);
      });
    });

    it("keeps a verified QR price when the buyer must choose fewer tickets", async () => {
      const listing = await createTestListing({
        maxAttendees: 2,
        maxQuantity: 5,
        unitPrice: 500,
      });
      const token = await bookToken(listing.slug, { quantity: 1, value: 250 });
      const response = await submitTicketForm(listing.slug, {
        [`quantity${listing.id}`]: "3",
        name: "Ada",
        qrToken: token,
      });
      const html = await expectFormError(
        response,
        bookingError.maximum(listing.name, 2),
        422,
      );
      expect(extractInputValue(html, "qrToken")).toBe(token);
      expect(html).toContain(
        "That quantity is not available. Choose another quantity.",
      );
      expect(await getAttendeesRaw(listing.id)).toEqual([]);
    });

    it("keeps the signed price and the buyer's quantity after a contact error", async () => {
      await setupStripe();
      const listing = await createTestListing({
        fields: "email",
        maxAttendees: 10,
        maxQuantity: 5,
        unitPrice: 500,
      });
      const token = await bookToken(listing.slug, { quantity: 1, value: 250 });
      const selection = { [`quantity${listing.id}`]: "3", name: "Ada" };
      await withStripe(async (stripe) => {
        const refused = await submitTicketForm(listing.slug, {
          ...selection,
          qrToken: token,
        });
        const html = await expectFormError(refused, "Email is required");
        expect(stripe.calls()).toBe(0);
        expect(hasSelectedOption(html, "3")).toBe(true);
        expect(extractInputValue(html, "qrToken")).toBe(token);
        const response = await awaitTestRequest(`/ticket/${listing.slug}`, {
          data: {
            ...selection,
            csrfToken: extractCsrfToken(html)!,
            email: "ada@example.com",
            qrToken: extractInputValue(html, "qrToken")!,
          },
        });
        expectStripeCheckoutAtPrice(response, stripe, 250);
        expect(stripe.getCaptured()!.items[0]!.quantity).toBe(3);
      });
    });

    it("never restores a token from an unverified form or another listing", async () => {
      const listing = await createTestListing({ fields: "email" });
      const valid = await bookToken(listing.slug);
      const html = await expectMissingCsrfRejected(`/ticket/${listing.slug}`, {
        qrToken: valid,
      });
      expect(html).not.toContain(valid);
      const other = await bookToken("another-listing");
      const refused = await submitTicketForm(listing.slug, {
        name: "Ada",
        qrToken: other,
      });
      expect(await expectFormError(refused, "Email is required")).not.toContain(
        other,
      );
    });

    it("ignores a changed token and uses the stored price", async () => {
      await setupStripe();
      const listing = await createTestListing({
        fields: "email",
        maxAttendees: 10,
        unitPrice: 500,
      });
      await withStripe(async (stripe) => {
        const response = await submitTicketForm(listing.slug, {
          [`quantity${listing.id}`]: "1",
          email: "ada@example.com",
          name: "Ada",
          qrToken: "qr1.forged.signature",
        });
        expectStripeCheckoutAtPrice(response, stripe, 500);
      });
    });

    it("keeps the free booking path available without a token", async () => {
      const listing = await createTestListing({
        fields: "email",
        maxAttendees: 10,
        unitPrice: 0,
      });
      const response = await submitTicketForm(listing.slug, {
        [`quantity${listing.id}`]: "1",
        email: "ada@example.com",
        name: "Ada",
      });

      expect(response.status).toBe(303);
      expect((await getAttendeesRaw(listing.id)).length).toBe(1);
    });
  });
});
