/** Label behavior for the split attendee merge service test suite. */
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  bookingConflictLabel,
  bookingKey,
  hasBookingConflicts,
  nonConflictAnswerLabel,
} from "#features/attendees/merge-diff-rules.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("attendee merge service", { db: true }, () => {
  describe("bookingKey", () => {
    it("formats key with start_at", () => {
      expect(bookingKey(1, "2026-05-01", 0, 0)).toBe("1:2026-05-01:0:0");
    });

    it("formats key with null start_at", () => {
      expect(bookingKey(1, null, 0, 0)).toBe("1:null:0:0");
    });

    it("distinguishes rows by parent_listing_id", () => {
      expect(bookingKey(5, null, 1, 0)).toBe("5:null:1:0");
      expect(bookingKey(5, null, 2, 0)).toBe("5:null:2:0");
    });

    it("distinguishes rows by package_group_id", () => {
      expect(bookingKey(5, null, 0, 3)).toBe("5:null:0:3");
      expect(bookingKey(5, null, 0, 4)).toBe("5:null:0:4");
    });
  });

  describe("nonConflictAnswerLabel", () => {
    it("returns target label when target has answer", () => {
      const item = {
        conflict: false,
        questionId: 1,
        questionText: "Q?",
        sourceAnswerId: null,
        sourceAnswerText: null,
        targetAnswerId: 10,
        targetAnswerText: "Red",
      };
      expect(nonConflictAnswerLabel(item)).toEqual({
        answer: "Red",
        from: "target",
      });
    });

    it("returns source label when only source has answer", () => {
      const item = {
        conflict: false,
        questionId: 1,
        questionText: "Q?",
        sourceAnswerId: 20,
        sourceAnswerText: "Water",
        targetAnswerId: null,
        targetAnswerText: null,
      };
      expect(nonConflictAnswerLabel(item)).toEqual({
        answer: "Water",
        from: "source",
      });
    });
  });

  describe("bookingConflictLabel", () => {
    it("returns Duplicate for duplicate conflict class", () => {
      expect(bookingConflictLabel({ conflictClass: "duplicate" })).toBe(
        "Duplicate",
      );
    });

    it("returns Conflicting metadata for conflicting_metadata class", () => {
      expect(
        bookingConflictLabel({ conflictClass: "conflicting_metadata" }),
      ).toBe("Conflicting metadata");
    });
  });

  describe("hasBookingConflicts", () => {
    it("returns false when all items are moveable", () => {
      expect([
        hasBookingConflicts([]),
        hasBookingConflicts([
          { conflictClass: "moveable" },
          { conflictClass: "moveable" },
        ]),
      ]).toEqual([false, false]);
    });

    it("returns true for either non-moveable conflict class", () => {
      expect([
        hasBookingConflicts([
          { conflictClass: "moveable" },
          { conflictClass: "duplicate" },
        ]),
        hasBookingConflicts([{ conflictClass: "conflicting_metadata" }]),
      ]).toEqual([true, true]);
    });
  });
});
