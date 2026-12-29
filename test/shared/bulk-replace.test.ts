import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  applyNameReplacement,
  buildDuplicatePreview,
  computeDayOffset,
  formatIsoForPreview,
  shiftUtcIsoByDays,
} from "#shared/bulk-replace.ts";

describe("bulk-replace", () => {
  describe("applyNameReplacement", () => {
    it("replaces every occurrence of the find substring", () => {
      expect(
        applyNameReplacement("Spring Workshop Spring", "Spring", "Autumn"),
      ).toBe("Autumn Workshop Autumn");
    });

    it("returns the original name when find is empty", () => {
      expect(applyNameReplacement("Spring 2026", "", "anything")).toBe(
        "Spring 2026",
      );
    });

    it("leaves the name unchanged when find is absent", () => {
      expect(applyNameReplacement("Summer 2026", "Spring", "Autumn")).toBe(
        "Summer 2026",
      );
    });

    it("allows deleting the find substring by using empty replace", () => {
      expect(applyNameReplacement("Spring Workshop", "Spring ", "")).toBe(
        "Workshop",
      );
    });
  });

  describe("computeDayOffset", () => {
    it("returns the day count between two dates (replace - find)", () => {
      expect(computeDayOffset("2026-04-16", "2026-04-23")).toBe(7);
    });

    it("returns a negative offset when replace is earlier", () => {
      expect(computeDayOffset("2026-04-23", "2026-04-16")).toBe(-7);
    });

    it("spans months and years correctly", () => {
      expect(computeDayOffset("2026-12-31", "2027-01-02")).toBe(2);
    });

    it("returns 0 when either date is empty or malformed", () => {
      expect(computeDayOffset("", "2026-04-23")).toBe(0);
      expect(computeDayOffset("2026-04-16", "")).toBe(0);
      expect(computeDayOffset("not-a-date", "2026-04-23")).toBe(0);
      expect(computeDayOffset("2026-04-16", "not-a-date")).toBe(0);
      for (const invalid of ["2026-02-30", "2026-03"]) {
        expect(computeDayOffset(invalid, "2026-03-09")).toBe(0);
        expect(computeDayOffset("2026-03-09", invalid)).toBe(0);
      }
    });
  });

  describe("shiftUtcIsoByDays", () => {
    it("adds days to a UTC ISO datetime", () => {
      expect(shiftUtcIsoByDays("2026-04-16T09:00:00.000Z", 7)).toBe(
        "2026-04-23T09:00:00.000Z",
      );
    });

    it("accepts negative offsets", () => {
      expect(shiftUtcIsoByDays("2026-04-16T09:00:00.000Z", -1)).toBe(
        "2026-04-15T09:00:00.000Z",
      );
    });

    it("returns the input unchanged for zero-day offsets", () => {
      const iso = "2026-04-16T09:00:00.000Z";
      expect(shiftUtcIsoByDays(iso, 0)).toBe(iso);
    });

    it("returns the exact input string for zero-day offsets, not a reparsed equivalent", () => {
      // A non-canonical-but-equivalent ISO string (no milliseconds) is
      // Date-parseable, but `new Date(...).toISOString()` would normalize it
      // to a *different* string (".000" appended) — so this only passes if
      // the zero-day short-circuit actually returns the input untouched
      // rather than recomputing through Date.parse/toISOString.
      const iso = "2026-04-16T09:00:00Z";
      expect(shiftUtcIsoByDays(iso, 0)).toBe(iso);
    });

    it("returns empty string for empty input", () => {
      expect(shiftUtcIsoByDays("", 5)).toBe("");
    });

    it("leaves the preview blank for a date outside the supported years", () => {
      const copies = buildDuplicatePreview(
        [{ date: "2026-06-15T10:00:00Z", id: 1, name: "Summer" }],
        {
          dateFind: "2020-01-01",
          dateReplace: "9999-01-01",
          nameFind: "",
          nameReplace: "",
        },
      );
      const dates = copies.map((row) =>
        formatIsoForPreview(row.newDate, "UTC"),
      );
      expect(dates).toEqual([""]);
    });

    it("accepts the first and last UTC days but not the days outside them", () => {
      const first = "0001-01-01T00:00:00.000Z";
      const last = "9999-12-31T23:59:59.999Z";
      expect(shiftUtcIsoByDays("0001-01-02T00:00:00Z", -1)).toBe(first);
      expect(shiftUtcIsoByDays("9999-12-30T23:59:59.999Z", 1)).toBe(last);
      expect(shiftUtcIsoByDays(first, -1)).toBeNull();
      expect(shiftUtcIsoByDays(last, 1)).toBeNull();
    });
  });

  describe("buildDuplicatePreview", () => {
    const listings = [
      { date: "2026-04-16T09:00:00.000Z", id: 1, name: "Spring Workshop" },
      { date: "2026-04-18T12:00:00.000Z", id: 2, name: "Spring Picnic" },
    ];

    it("applies both name and date replacements across all listings", () => {
      const rows = buildDuplicatePreview(listings, {
        dateFind: "2026-04-16",
        dateReplace: "2026-04-23",
        nameFind: "Spring",
        nameReplace: "Autumn",
      });
      expect(rows).toEqual([
        {
          id: 1,
          newDate: "2026-04-23T09:00:00.000Z",
          newName: "Autumn Workshop",
          originalDate: "2026-04-16T09:00:00.000Z",
          originalName: "Spring Workshop",
        },
        {
          id: 2,
          newDate: "2026-04-25T12:00:00.000Z",
          newName: "Autumn Picnic",
          originalDate: "2026-04-18T12:00:00.000Z",
          originalName: "Spring Picnic",
        },
      ]);
    });

    it("echoes the original values when no replacements are set", () => {
      const rows = buildDuplicatePreview(listings, {
        dateFind: "",
        dateReplace: "",
        nameFind: "",
        nameReplace: "",
      });
      expect(rows[0]!.newName).toBe("Spring Workshop");
      expect(rows[0]!.newDate).toBe("2026-04-16T09:00:00.000Z");
    });

    it("returns an empty array when the group has no listings", () => {
      expect(
        buildDuplicatePreview([], {
          dateFind: "2026-04-16",
          dateReplace: "2026-04-23",
          nameFind: "Spring",
          nameReplace: "Autumn",
        }),
      ).toEqual([]);
    });
  });

  describe("formatIsoForPreview", () => {
    it("formats a UTC ISO string in the configured timezone", () => {
      expect(
        formatIsoForPreview("2026-06-15T13:00:00.000Z", "Europe/London"),
      ).toBe("2026-06-15 14:00");
    });

    it("returns empty string for empty input", () => {
      expect(formatIsoForPreview("", "Europe/London")).toBe("");
    });
  });
});
