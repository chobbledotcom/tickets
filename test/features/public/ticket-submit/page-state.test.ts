/**
 * Direct tests for the page-state checks at form parse: the quantity limits
 * for listings, packages, and add-ons; the terms box; and the closed and
 * sold-out page states.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { bookingError } from "#booking/form.ts";
import { buildTicketListing } from "#booking/model.ts";
import { validateFormState } from "#routes/public/ticket-submit/parse.ts";
import type { TicketCtx } from "#routes/public/types.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { hiddenPackageWithMember } from "#test-utils/hidden-package.ts";
import { insertModifier, patchModifier } from "#test-utils/modifiers.ts";
import {
  oneListingTicketContext,
  pageBookingTree,
  quantityForm,
  ticketContext,
  twoListingContext,
} from "#test-utils/ticket-ctx.ts";

/** The page context with its listings replaced, for the state a real page
 * cannot reach in one shot (a closed listing beside an open one). */
const withListings = (
  ctx: TicketCtx,
  listings: ReturnType<typeof buildTicketListing>[],
): TicketCtx => ({ ...ctx, listings });

describeWithEnv("ticket-submit parse", { db: true }, () => {
  describe("validateFormState", () => {
    it("refuses a standalone quantity above what the listing can sell", async () => {
      const listing = await createTestListing({
        maxAttendees: 5,
        maxQuantity: 3,
      });
      const ctx = await ticketContext([listing.id]);

      expect(
        validateFormState(
          quantityForm({ [listing.id]: 4 }),
          ctx,
          pageBookingTree(ctx),
        ),
      ).toEqual({ error: bookingError.maximum(listing.name, 3), status: 422 });
      expect(
        validateFormState(
          quantityForm({ [listing.id]: 3 }),
          ctx,
          pageBookingTree(ctx),
        ),
      ).toBeNull();
    });

    it("refuses a package count above the bundles the page can sell", async () => {
      const { ctx, group, tree } = await hiddenPackageWithMember();

      expect(
        validateFormState(quantityForm({}, { [group.id]: 6 }), ctx, tree),
      ).toEqual({
        error: bookingError.packageMaximum("Mystery Box", 5),
        status: 422,
      });
      expect(
        validateFormState(quantityForm({}, { [group.id]: 5 }), ctx, tree),
      ).toBeNull();
    });

    it("reports a conflict if the package no longer fits its group", async () => {
      const { ctx, group, member, tree } = await hiddenPackageWithMember();
      const full = {
        ...ctx,
        packageGroupRemainingByGroupId: new Map([[group.id, 0]]),
        packageMemberGroupIds: new Map([[member.id, [group.id]]]),
      };
      const form = quantityForm({}, { [group.id]: 1 });
      expect(validateFormState(form, full, tree)).toEqual({
        error: bookingError.packageMaximum(group.name, 0),
        status: 409,
      });
    });

    it("refuses an add-on count above its ceiling", async () => {
      const listing = await createTestListing({ maxAttendees: 5 });
      const addOn = await insertModifier({ name: "Parking" });
      await patchModifier(addOn.id, { trigger: "optional" });
      const ctx = await ticketContext([listing.id]);
      const form = quantityForm({ [listing.id]: 1 });
      form.set(`addon${addOn.id}`, "99");

      expect(validateFormState(form, ctx, pageBookingTree(ctx))).toEqual({
        error: bookingError.addOnMaximum("Parking", 20),
        status: 422,
      });
      form.set(`addon${addOn.id}`, "20");
      expect(validateFormState(form, ctx, pageBookingTree(ctx))).toBeNull();
    });

    it("refuses a form that skipped the terms box", async () => {
      const listing = await createTestListing({ maxAttendees: 5 });
      const ctx = { ...(await ticketContext([listing.id])), terms: "/terms" };

      expect(
        validateFormState(
          quantityForm({ [listing.id]: 1 }),
          ctx,
          pageBookingTree(ctx),
        ),
      ).toEqual({
        error: "You must agree to the terms and conditions",
        status: 422,
      });
    });

    it("accepts the same form with the terms box ticked", async () => {
      const listing = await createTestListing({ maxAttendees: 5 });
      const ctx = { ...(await ticketContext([listing.id])), terms: "/terms" };
      const form = quantityForm({ [listing.id]: 1 });
      form.set("agreeTerms", "1");

      expect(validateFormState(form, ctx, pageBookingTree(ctx))).toBeNull();
    });

    it("says registration closed when every listing is closed", async () => {
      const { ctx } = await oneListingTicketContext();
      const closed = withListings(ctx, [
        buildTicketListing(ctx.listings[0]!.listing, true, undefined),
      ]);

      expect(
        validateFormState(quantityForm({}), closed, pageBookingTree(closed)),
      ).toEqual({
        error: "Sorry, registration closed while you were submitting.",
        status: 409,
      });
    });

    it("says sold out when the page has no spots left", async () => {
      const { ctx } = await oneListingTicketContext();
      const soldOut = withListings(ctx, [
        buildTicketListing(ctx.listings[0]!.listing, false, 0),
      ]);

      expect(
        validateFormState(quantityForm({}), soldOut, pageBookingTree(soldOut)),
      ).toEqual({ error: "Sorry, not enough spots available", status: 409 });
    });

    it("refuses a quantity chosen on a closed listing", async () => {
      const { ctx, first, second } = await twoListingContext();
      const halfClosed = withListings(ctx, [
        buildTicketListing(ctx.listings[0]!.listing, true, undefined),
        ctx.listings[1]!,
      ]);

      expect(
        validateFormState(
          quantityForm({ [first.id]: 1 }),
          halfClosed,
          pageBookingTree(halfClosed),
        ),
      ).toEqual({
        error: "Sorry, registration closed while you were submitting.",
        status: 409,
      });
      expect(
        validateFormState(
          quantityForm({ [second.id]: 1 }),
          halfClosed,
          pageBookingTree(halfClosed),
        ),
      ).toBeNull();
    });

    it("reads a quantity box that carries no number as zero", async () => {
      // A crafted or half-cleared POST must not read as a chosen quantity.
      const { ctx, first } = await twoListingContext();
      const halfClosed = withListings(ctx, [
        buildTicketListing(ctx.listings[0]!.listing, true, undefined),
        ctx.listings[1]!,
      ]);
      const form = quantityForm({});
      form.set(`quantity${first.id}`, "abc");

      expect(
        validateFormState(form, halfClosed, pageBookingTree(halfClosed)),
      ).toBeNull();
    });
  });
});
