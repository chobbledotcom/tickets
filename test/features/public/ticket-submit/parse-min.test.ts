/**
 * Direct tests for the minimum-quantity booking rule at form parse: a posted
 * quantity in 1..minimum-1 on an offered row refuses with the buyer reason,
 * while sold-out and closed rows keep their existing skip behaviour.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { bookingError } from "#booking/form.ts";
import { buildTicketListing, type TicketListing } from "#booking/model.ts";
import { validateFormState } from "#routes/public/ticket-submit/parse.ts";
import {
  REGISTRATION_CLOSED_SUBMIT_MESSAGE,
  type TicketCtx,
} from "#routes/public/types.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createHiddenPackageGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  pageBookingTree,
  quantityForm,
  ticketContext,
} from "#test-utils/ticket-ctx.ts";

/** The page context with its listings replaced, for the states a real page
 * cannot reach in one shot (sold out by the minimum, or closed). */
const withListings = (
  ctx: TicketCtx,
  listings: TicketListing[],
): TicketCtx => ({ ...ctx, listings });

describeWithEnv("ticket-submit parse — minimum quantity", { db: true }, () => {
  describe("validateFormState", () => {
    /** A listing that sells at least three per purchase. */
    const makeMinimumListing = () =>
      createTestListing({
        maxAttendees: 5,
        maxQuantity: 10,
        minQuantity: 3,
      });

    it("refuses a posted quantity below the minimum on an offered row", async () => {
      const listing = await makeMinimumListing();
      const ctx = await ticketContext([listing.id]);

      expect(
        validateFormState(
          quantityForm({ [listing.id]: 2 }),
          ctx,
          pageBookingTree(ctx),
        ),
      ).toEqual({
        error: bookingError.minimum(listing.name, listing.minQuantity),
        status: 422,
      });
    });

    it("accepts a quantity of exactly the minimum", async () => {
      const listing = await makeMinimumListing();
      const ctx = await ticketContext([listing.id]);

      expect(
        validateFormState(
          quantityForm({ [listing.id]: 3 }),
          ctx,
          pageBookingTree(ctx),
        ),
      ).toBe(null);
    });

    it("accepts a quantity of zero", async () => {
      const listing = await makeMinimumListing();
      const ctx = await ticketContext([listing.id]);

      expect(
        validateFormState(
          quantityForm({ [listing.id]: 0 }),
          ctx,
          pageBookingTree(ctx),
        ),
      ).toBe(null);
    });

    it("a sold-out row's posted quantity is skipped, below or above the minimum", async () => {
      const listing = await makeMinimumListing();
      const spare = await createTestListing({ maxAttendees: 5 });
      const ctx = await ticketContext([listing.id, spare.id]);
      // The minimum listing's group pool (2) sits below its minimum (3), so
      // its row is sold out; the spare row keeps the page bookable. The
      // sold-out behaviour wins for a posted count of any size — the minimum
      // refusal never fires.
      const soldOutByMinimum = withListings(ctx, [
        buildTicketListing(ctx.listings[0]!.listing, false, 2),
        ctx.listings[1]!,
      ]);

      expect(
        validateFormState(
          quantityForm({ [listing.id]: 5, [spare.id]: 0 }),
          soldOutByMinimum,
          pageBookingTree(soldOutByMinimum),
        ),
      ).toBe(null);
      expect(
        validateFormState(
          quantityForm({ [listing.id]: 2, [spare.id]: 0 }),
          soldOutByMinimum,
          pageBookingTree(soldOutByMinimum),
        ),
      ).toBe(null);
    });

    it("a closed row refuses with the closed message, not the minimum one", async () => {
      const listing = await makeMinimumListing();
      const spare = await createTestListing({ maxAttendees: 5 });
      const ctx = await ticketContext([listing.id, spare.id]);
      const closedRow = withListings(ctx, [
        buildTicketListing(ctx.listings[0]!.listing, true, undefined),
        ctx.listings[1]!,
      ]);

      expect(
        validateFormState(
          quantityForm({ [listing.id]: 2 }),
          closedRow,
          pageBookingTree(closedRow),
        ),
      ).toEqual({ error: REGISTRATION_CLOSED_SUBMIT_MESSAGE, status: 409 });
    });

    /** A hidden one-member package whose member sells at least three per
     * purchase, with the form context that offers it. */
    const makePackageContext = async () => {
      const group = await createHiddenPackageGroup("Mystery Box");
      const member = await createTestListing({
        groupId: group.id,
        maxAttendees: 5,
        maxQuantity: 5,
        minQuantity: 3,
        name: "Secret Contents",
      });
      return { ctx: await ticketContext([member.id], group), group, member };
    };

    it("names the package, not its member, for a hidden package's minimum", async () => {
      // A concealed member's name must not reach the buyer: the refusal uses
      // the package's own name as the stand-in, as every other booking error
      // does.
      const { ctx } = await makePackageContext();
      const tree = pageBookingTree(ctx);

      expect(
        validateFormState(
          quantityForm({}, { [ctx.packages[0]!.groupId]: 1 }),
          ctx,
          tree,
        ),
      ).toEqual({
        error: "Sorry, Mystery Box sells at least 3 per order.",
        status: 422,
      });
      expect(
        validateFormState(
          quantityForm({}, { [ctx.packages[0]!.groupId]: 3 }),
          ctx,
          tree,
        ),
      ).toBe(null);
    });

    it("a package member without a stored quantity counts one per package", async () => {
      // The stored member quantities can lack a member (a member added
      // before the quantity column existed), so the fold defaults that
      // member to one unit per package, the same way the page select does.
      const { ctx } = await makePackageContext();
      // A member absent from the stored quantity map: build the same shape
      // the page render tests build, one package whose map misses its member.
      const withoutQuantity = {
        ...ctx.packages[0]!,
        quantities: new Map<number, number>(),
      };
      const packageCtx = { ...ctx, packages: [withoutQuantity] };
      const groupId = ctx.packages[0]!.groupId;
      const tree = pageBookingTree(packageCtx);

      expect(
        validateFormState(quantityForm({}, { [groupId]: 2 }), packageCtx, tree),
      ).toEqual({
        error: "Sorry, Mystery Box sells at least 3 per order.",
        status: 422,
      });
      expect(
        validateFormState(quantityForm({}, { [groupId]: 3 }), packageCtx, tree),
      ).toBe(null);
    });
  });
});
