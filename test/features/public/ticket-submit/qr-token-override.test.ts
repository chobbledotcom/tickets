/**
 * Direct tests for the QR token override at form parse: a token signed for
 * the page reprices its listing, and every other case leaves the prices
 * alone.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { verifiedQrOverrideOrNull } from "#features/public/ticket-submit/parse.ts";
import type { TicketCtx } from "#features/public/types.ts";
import { FormParams } from "#shared/forms/data.ts";
import { buildQrBookPayload, signQrBookToken } from "#shared/qr/token.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { ticketContext } from "#test-utils/ticket-ctx.ts";

/** A QR token signed for `slug`, carrying one fixed override price. */
const signedTokenFor = (slug: string): Promise<string> =>
  signQrBookToken(slug, buildQrBookPayload({ value: 2500 }));

const submittedOverride = (ctx: TicketCtx, token: string | null) => {
  const form = new FormParams();
  if (token !== null) form.set("qrToken", token);
  return verifiedQrOverrideOrNull(form, ctx);
};

describeWithEnv("ticket-submit parse", { db: true }, () => {
  describe("verifiedQrOverrideOrNull", () => {
    it("overrides a fixed-price listing's price from a signed token", async () => {
      const listing = await createTestListing({ unitPrice: 1000 });
      const ctx = await ticketContext([listing.id]);

      const token = await signedTokenFor(listing.slug);
      expect(await submittedOverride(ctx, token)).toEqual({
        listingId: listing.id,
        price: 2500,
      });
    });

    it("applies a free-price token as a zero-price override", async () => {
      const listing = await createTestListing({ unitPrice: 1000 });
      const ctx = await ticketContext([listing.id]);

      const token = await signQrBookToken(
        listing.slug,
        buildQrBookPayload({ value: 0 }),
      );
      expect((await submittedOverride(ctx, token))?.price).toBe(0);
    });

    it("ignores a price that the buyer can edit", async () => {
      const listing = await createTestListing({ canPayMore: true });
      const ctx = await ticketContext([listing.id]);
      expect(
        await submittedOverride(ctx, await signedTokenFor(listing.slug)),
      ).toBeNull();
    });

    it("ignores a signed link with no price", async () => {
      const listing = await createTestListing({ unitPrice: 1000 });
      const ctx = await ticketContext([listing.id]);
      const token = await signQrBookToken(
        listing.slug,
        buildQrBookPayload({ name: "Ava" }),
      );
      expect(await submittedOverride(ctx, token)).toBeNull();
    });

    it("never reprices a group with a listing token", async () => {
      const listing = await createTestListing({ unitPrice: 1000 });
      const ctx = await ticketContext([listing.id]);
      const token = await signedTokenFor("group-page");
      expect(
        await submittedOverride({ ...ctx, slugs: ["group-page"] }, token),
      ).toBeNull();
    });

    it("never reprices a multi-listing page with one or two slugs", async () => {
      const first = await createTestListing({ unitPrice: 1000 });
      const second = await createTestListing({ unitPrice: 1000 });
      const ctx = await ticketContext([first.id, second.id]);
      const token = await signedTokenFor(first.slug);

      expect(await submittedOverride(ctx, token)).toBeNull();
      expect(
        await submittedOverride({ ...ctx, slugs: [first.slug] }, token),
      ).toBeNull();
    });

    it("leaves prices alone when no token is posted", async () => {
      const listing = await createTestListing({ unitPrice: 1000 });
      const ctx = await ticketContext([listing.id]);

      expect(await submittedOverride(ctx, null)).toBeNull();
    });

    it("leaves prices alone for a token signed for another slug", async () => {
      const listing = await createTestListing({ unitPrice: 1000 });
      const other = await createTestListing({ unitPrice: 1000 });
      const ctx = await ticketContext([listing.id]);

      expect(
        await submittedOverride(ctx, await signedTokenFor(other.slug)),
      ).toBeNull();
    });
  });
});
