import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getAttendeeBookingRowsByTokens } from "#db/attendees/tokens.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendeeDirect } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";

describeWithEnv(
  "db > attendees > getAttendeeBookingRowsByTokens",
  {
    db: true,
  },
  () => {
    it("returns an empty list for no tokens", async () => {
      expect(await getAttendeeBookingRowsByTokens([])).toEqual({
        orders: [],
        pastOrderCount: 0,
        pastOrderValue: 0,
      });
    });

    it("resolves tokens to booking rows without returning PII", async () => {
      const listing = await createTestListing({
        maxAttendees: 5,
        name: "Narrow",
      });
      const { attendee, token } = await createTestAttendeeDirect(
        listing.id,
        "Narrow Person",
        "narrow@example.com",
      );

      const { orders: rows } = await getAttendeeBookingRowsByTokens([token]);
      expect(rows[0]?.id).toBe(attendee.id);
      expect(rows[0]?.bookings.map((line) => line.listing_id)).toEqual([
        listing.id,
      ]);
      expect(Object.keys(rows[0]!.bookings[0]!).sort()).toEqual([
        "checked_in",
        "listing_id",
        "listing_name",
        "quantity",
      ]);
      expect(rows[0]!.bookings[0]!.listing_name).toBe("Narrow");
      expect(rows[0]!.total_value).toBe(0);
      expect("pii_blob" in rows[0]!).toBe(false);
    });

    it("drops no-quantity lines from resolved bookings", async () => {
      const listing = await createTestListing({
        maxAttendees: 5,
        name: "No Qty",
      });
      const { token } = await createTestAttendeeDirect(
        listing.id,
        "No Qty",
        "noqty@example.com",
        0,
      );

      expect(await getAttendeeBookingRowsByTokens([token])).toEqual({
        orders: [],
        pastOrderCount: 0,
        pastOrderValue: 0,
      });
    });
  },
);
