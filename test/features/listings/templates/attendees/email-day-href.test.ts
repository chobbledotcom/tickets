/**
 * When the roster offers "Email this date's attendees". Each case it withholds
 * the link for is a page the link would otherwise break on.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { emailDayHrefFor } from "#features/listings/attendees.tsx";
import { withAdminRole, withOwnerRole } from "#test-utils/admin-page-test.ts";
import { testAttendee } from "#test-utils/factories.ts";

const DAY = "2026-03-02";

/** A booking on DAY: one ticket, an email, and a stored one-day range. */
const bookedBy = (email: string, quantity = 1) =>
  testAttendee({ date: DAY, email, end_date: "2026-03-03", quantity });

describe("emailDayHrefFor", () => {
  it("links an owner to the day's compose page", () => {
    expect(
      withOwnerRole(() =>
        emailDayHrefFor(7, DAY, [bookedBy("rachel@example.com")]),
      ),
    ).toBe("/admin/emails?listing=7&day=2026-03-02");
  });

  it("offers nothing when no date is chosen", () => {
    // Without a date the listing's own Email action already covers every date.
    expect(
      withOwnerRole(() =>
        emailDayHrefFor(7, null, [bookedBy("rachel@example.com")]),
      ),
    ).toBe(undefined);
  });

  it("offers nothing to a manager", () => {
    // A manager can open this roster but not /admin/emails.
    expect(
      withAdminRole("manager", () =>
        emailDayHrefFor(7, DAY, [bookedBy("rachel@example.com")]),
      ),
    ).toBe(undefined);
  });

  it("offers nothing when nobody on the day has an email", () => {
    // The compose page 404s on an empty recipient set.
    withOwnerRole(() => {
      expect(emailDayHrefFor(7, DAY, [])).toBe(undefined);
      expect(emailDayHrefFor(7, DAY, [bookedBy("")])).toBe(undefined);
      expect(emailDayHrefFor(7, DAY, [bookedBy("  ")])).toBe(undefined);
    });
  });

  it("ignores a booking that holds no ticket", () => {
    // The recipient query counts only rows with a quantity, so a quantity-0
    // row on its own is nobody to write to.
    expect(
      withOwnerRole(() =>
        emailDayHrefFor(7, DAY, [bookedBy("rachel@example.com", 0)]),
      ),
    ).toBe(undefined);
  });

  it("offers the link on every day a stay covers, and not the day it ends", () => {
    const stay = testAttendee({
      date: "2026-03-02",
      email: "priya@example.com",
      end_date: "2026-03-05",
    });

    withOwnerRole(() => {
      for (const day of ["2026-03-02", "2026-03-03", "2026-03-04"]) {
        expect(emailDayHrefFor(7, day, [stay])).toBe(
          `/admin/emails?listing=7&day=${day}`,
        );
      }
      expect(emailDayHrefFor(7, "2026-03-05", [stay])).toBe(undefined);
    });
  });

  it("ignores a booking with no stored range", () => {
    // The recipient query reads the stored [date, end_date) range, and a row
    // without one is counted for no day anywhere, capacity included. Offering
    // the link for it would promise a compose page that 404s.
    expect(
      withOwnerRole(() =>
        emailDayHrefFor(7, DAY, [
          testAttendee({
            date: DAY,
            email: "rachel@example.com",
            end_date: null,
          }),
        ]),
      ),
    ).toBe(undefined);
  });
});
