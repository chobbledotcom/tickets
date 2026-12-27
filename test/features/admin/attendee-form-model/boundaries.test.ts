import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  isPaymentLockedLine,
  parseAttendeeForm,
} from "#features/admin/attendee-form-model.ts";
import { attendeeBalanceNotice } from "#features/admin/attendee-form-validation.ts";
import {
  line,
  makeForm,
} from "#test/features/admin/attendee-form-model/fixtures.ts";
import { bookingRow } from "#test-utils/factories.ts";

describe("attendee form model > boundaries", () => {
  it("one penny paid locks a line", () => {
    expect(
      isPaymentLockedLine(
        line({ existingBooking: bookingRow({ price_paid: 1 }) }),
      ),
    ).toBe(true);
  });

  it("reads the return link and a status id of 1", () => {
    const parsed = parseAttendeeForm(
      makeForm({ name: "X", returnUrl: "/admin/calendar", statusId: "1" }),
      new Map(),
    );
    expect(parsed.returnUrl).toBe("/admin/calendar");
    expect(parsed.statusId).toBe(1);
  });

  describe("a balance of one penny", () => {
    const paid = { isPaidDefault: true, isReservation: false };
    const reservation = { isPaidDefault: false, isReservation: true };

    it("still warns on a paid status", () => {
      expect(attendeeBalanceNotice(paid, 1, 1000, 999)?.tone).toBe("warning");
    });

    it("keeps a reservation quiet", () => {
      expect(attendeeBalanceNotice(reservation, 1, 1000, 999)).toBeNull();
    });

    it("still owed on a reservation warns", () => {
      expect(attendeeBalanceNotice(reservation, 0, 1000, 999)?.tone).toBe(
        "warning",
      );
    });

    it("paid in full on a reservation nudges", () => {
      expect(attendeeBalanceNotice(reservation, 0, 1, 1)?.tone).toBe("info");
    });
  });
});
