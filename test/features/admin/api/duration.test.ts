import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import { assertJson } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookAttendee } from "#test-utils/db-helpers/attendee-payments.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { apiRequest } from "#test-utils/session.ts";

describeWithEnv("Admin API listing duration", { db: true }, () => {
  describe("PUT /api/admin/listings/:listingId", () => {
    it("updates duration_days", async () => {
      const listing = await createDailyTestListing({ maxAttendees: 10 });

      await assertJson(
        apiRequest(`/api/admin/listings/${listing.id}`, {
          body: { duration_days: 7 },
          method: "PUT",
        }),
        200,
        (body) => {
          expect(body.listing.duration_days).toBe(7);
        },
      );
    });

    it("preserves duration_days when omitted", async () => {
      const listing = await createDailyTestListing({
        durationDays: 5,
        maxAttendees: 10,
      });

      await assertJson(
        apiRequest(`/api/admin/listings/${listing.id}`, {
          body: { name: "Renamed" },
          method: "PUT",
        }),
        200,
        (body) => {
          expect(body.listing.name).toBe("Renamed");
          expect(body.listing.duration_days).toBe(5);
        },
      );
    });

    it("returns 422 for a fractional duration", async () => {
      const listing = await createTestListing({ name: "Whole Days" });
      await assertJson(
        apiRequest(`/api/admin/listings/${listing.id}`, {
          body: { duration_days: 2.5 },
          method: "PUT",
        }),
        422,
        (body) => {
          expect(body.error).toBe(
            "duration_days must be a whole number from 1 to 90",
          );
        },
      );
    });

    it("refuses switching a listing with undated bookings to daily", async () => {
      const listing = await createTestListing({
        maxAttendees: 2,
        name: "Hall",
      });
      await bookAttendee(listing, { quantity: 1 });
      await bookAttendee(listing, {
        email: "y@example.com",
        name: "Y",
        quantity: 1,
      });

      await assertJson(
        apiRequest(`/api/admin/listings/${listing.id}`, {
          body: { listing_type: "daily" },
          method: "PUT",
        }),
        409,
        (body) => {
          expect(body.error).toBe(
            t("listings_table.switch_daily_undated_guard", { count: 2 }),
          );
        },
      );

      await assertJson(
        apiRequest(`/api/admin/listings/${listing.id}`),
        200,
        (body) => {
          expect(body.listing.listing_type).toBe("standard");
        },
      );
    });
  });
});
