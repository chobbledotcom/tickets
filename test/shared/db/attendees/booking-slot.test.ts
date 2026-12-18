import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { BookingReviewSchema } from "#db/attendees/booking-review.ts";
import {
  bookingSlotKey,
  hasDuplicateBookingSlot,
  parseBookingSlotKey,
} from "#db/attendees/booking-slot.ts";
import { parseOrNull } from "#shared/validation/parse.ts";

describe("db > attendees > booking-slot", () => {
  describe("bookingSlotKey", () => {
    it("produces stable key for listing + date", () => {
      expect(bookingSlotKey(1, "2026-07-01")).toBe("1|2026-07-01|0|0");
    });

    it("uses empty string for null date", () => {
      expect(bookingSlotKey(1, null)).toBe("1||0|0");
    });

    it("uses empty string for undefined date", () => {
      expect(bookingSlotKey(1, undefined)).toBe("1||0|0");
    });

    it("includes parentListingId when non-zero", () => {
      expect(bookingSlotKey(7, "2026-07-01", 42)).toBe("7|2026-07-01|42|0");
    });

    it("includes packageGroupId when non-zero", () => {
      expect(bookingSlotKey(7, "2026-07-01", 0, 3)).toBe("7|2026-07-01|0|3");
    });

    it("same child under different parents produces distinct keys", () => {
      const a = bookingSlotKey(7, "2026-07-01", 10);
      const b = bookingSlotKey(7, "2026-07-01", 20);
      expect(a).not.toBe(b);
    });

    it("same listing through different packages produces distinct keys", () => {
      const a = bookingSlotKey(7, "2026-07-01", 0, 3);
      const b = bookingSlotKey(7, "2026-07-01", 0, 4);
      expect(a).not.toBe(b);
    });
  });

  describe("hasDuplicateBookingSlot", () => {
    it("empty list is not a duplicate", () => {
      expect(hasDuplicateBookingSlot([])).toBe(false);
    });

    it("single line is not a duplicate", () => {
      expect(
        hasDuplicateBookingSlot([{ date: "2026-07-01", listingId: 1 }]),
      ).toBe(false);
    });

    it("two lines with different listing ids are not duplicates", () => {
      expect(
        hasDuplicateBookingSlot([
          { date: "2026-07-01", listingId: 1 },
          { date: "2026-07-01", listingId: 2 },
        ]),
      ).toBe(false);
    });

    it("two lines with the same listing id and date are duplicates", () => {
      expect(
        hasDuplicateBookingSlot([
          { date: "2026-07-01", listingId: 1 },
          { date: "2026-07-01", listingId: 1 },
        ]),
      ).toBe(true);
    });

    it("same child under different parents (multi-parent) is NOT a duplicate", () => {
      // The widened slot index (listing_id, attendee_id, start_at,
      // parent_listing_id, package_group_id) allows one row per (child, parent)
      // pair — these must not collide.
      expect(
        hasDuplicateBookingSlot([
          { date: "2026-07-01", listingId: 7, parentListingId: 10 },
          { date: "2026-07-01", listingId: 7, parentListingId: 20 },
        ]),
      ).toBe(false);
    });

    it("same listing booked through two different packages is NOT a duplicate", () => {
      // One row per package PATH: overlapping packages (or a package plus the
      // listing's own standalone line) keep one faithful row each.
      expect(
        hasDuplicateBookingSlot([
          { date: "2026-07-01", listingId: 7, packageGroupId: 3 },
          { date: "2026-07-01", listingId: 7, packageGroupId: 4 },
        ]),
      ).toBe(false);
    });

    it("a package line beside the listing's own standalone line is NOT a duplicate", () => {
      expect(
        hasDuplicateBookingSlot([
          { date: "2026-07-01", listingId: 7, packageGroupId: 3 },
          { date: "2026-07-01", listingId: 7 },
        ]),
      ).toBe(false);
    });

    it("two identical package-path lines ARE duplicates", () => {
      expect(
        hasDuplicateBookingSlot([
          { date: "2026-07-01", listingId: 7, packageGroupId: 3 },
          { date: "2026-07-01", listingId: 7, packageGroupId: 3 },
        ]),
      ).toBe(true);
    });

    it("two identical (child, date, parent) lines ARE duplicates", () => {
      // The same (child, date, parent) triple would still collide on the index.
      expect(
        hasDuplicateBookingSlot([
          { date: "2026-07-01", listingId: 7, parentListingId: 10 },
          { date: "2026-07-01", listingId: 7, parentListingId: 10 },
        ]),
      ).toBe(true);
    });

    it("undefined parentListingId is treated as 0", () => {
      // Two lines with undefined parentListingId collide (both treated as 0).
      expect(
        hasDuplicateBookingSlot([
          { date: "2026-07-01", listingId: 7 },
          { date: "2026-07-01", listingId: 7 },
        ]),
      ).toBe(true);
    });

    it("explicit parentListingId 0 and undefined are the same slot", () => {
      // undefined and 0 both normalise to 0 in the key — same slot, still a duplicate.
      expect(
        hasDuplicateBookingSlot([
          { date: "2026-07-01", listingId: 7 },
          { date: "2026-07-01", listingId: 7, parentListingId: 0 },
        ]),
      ).toBe(true);
    });
  });

  describe("parseBookingSlotKey", () => {
    it("round-trips valid undated, dated, parent, and package slot keys", () => {
      expect(parseBookingSlotKey(bookingSlotKey(7, null))).toEqual({
        listingId: 7,
        packageGroupId: 0,
        parentListingId: 0,
        startAt: null,
      });
      expect(
        parseBookingSlotKey(bookingSlotKey(7, "2026-07-01T00:00:00Z", 10, 3)),
      ).toEqual({
        listingId: 7,
        packageGroupId: 3,
        parentListingId: 10,
        startAt: "2026-07-01T00:00:00Z",
      });
    });

    it("rejects malformed slot keys", () => {
      for (const bad of [
        "",
        "7||0",
        "7||0|0|0",
        "0||0|0",
        "7|not-a-date|0|0",
        "7|2026-02-30T00:00:00Z|0|0",
        "7||-1|0",
        "7||0|abc",
      ]) {
        expect(parseBookingSlotKey(bad)).toBeNull();
      }
    });
  });

  describe("BookingReviewSchema", () => {
    it("accepts undated reviews and dated reviews with end after start", () => {
      expect(
        parseOrNull(BookingReviewSchema, {
          endAt: "",
          id: "4",
          quantity: "2",
          startAt: "",
        }),
      ).toEqual({ endAt: null, id: 4, quantity: 2, startAt: null });
      expect(
        parseOrNull(BookingReviewSchema, {
          endAt: "2026-06-07T00:00:00.000Z",
          id: "4",
          quantity: "2",
          startAt: "2026-06-06T00:00:00Z",
        }),
      ).toEqual({
        endAt: "2026-06-07T00:00:00.000Z",
        id: 4,
        quantity: 2,
        startAt: "2026-06-06T00:00:00Z",
      });
    });

    it("rejects half-null, equal, and reversed review date ranges", () => {
      for (const bad of [
        { endAt: "2026-06-07T00:00:00.000Z", startAt: "" },
        { endAt: "", startAt: "2026-06-06T00:00:00Z" },
        {
          endAt: "2026-06-06T00:00:00.000Z",
          startAt: "2026-06-06T00:00:00Z",
        },
        {
          endAt: "2026-06-05T00:00:00.000Z",
          startAt: "2026-06-06T00:00:00Z",
        },
      ]) {
        expect(
          parseOrNull(BookingReviewSchema, { id: "4", quantity: "2", ...bad }),
        ).toBeNull();
      }
    });
  });
});
