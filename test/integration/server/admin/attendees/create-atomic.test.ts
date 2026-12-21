import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import {
  withRejectedBookingWrite,
  withSkippedBookingWrite,
} from "#test-utils/atomic-booking.ts";
import { extractInputValue } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  attendeeLineFields,
  expectNoAttendeesForListings,
} from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { adminFormPost } from "#test-utils/session.ts";

describeWithEnv("admin attendee create atomic failures", { db: true }, () => {
  it("rolls back the first listing when a later guarded booking cannot be written", async () => {
    const first = await createTestListing({ maxAttendees: 5 });
    const full = await createTestListing({ maxAttendees: 0 });

    await withSkippedBookingWrite(full.id, async () => {
      const { response } = await adminFormPost("/admin/attendees/new", {
        name: "Admin Partial Capacity",
        ...attendeeLineFields([
          { eventId: first.id, quantity: 1 },
          { eventId: full.id, quantity: 1 },
        ]),
      });
      const html = await expectFormError(response, "Not enough spots", 409);
      expect(extractInputValue(html, "name")).toBe("Admin Partial Capacity");
    });

    await expectNoAttendeesForListings([first.id, full.id]);
  });

  it("rolls back every listing and returns a server error for an unexpected database failure", async () => {
    const first = await createTestListing({ maxAttendees: 5 });
    const rejected = await createTestListing({ maxAttendees: 5 });

    await withRejectedBookingWrite(rejected.id, async () => {
      await expect(
        adminFormPost("/admin/attendees/new", {
          name: "Admin Atomic",
          ...attendeeLineFields([
            { eventId: first.id, quantity: 1 },
            { eventId: rejected.id, quantity: 1 },
          ]),
        }),
      ).rejects.toThrow("unexpected booking write");
    });

    await expectNoAttendeesForListings([first.id, rejected.id]);
  });
});
