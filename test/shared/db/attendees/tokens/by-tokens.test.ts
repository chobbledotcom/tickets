import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getAttendeesByTokens } from "#db/attendees/tokens.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { attendeeWithoutBookings } from "#test-utils/db-helpers/booking-shapes.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";

describeWithEnv("db > attendees > getAttendeesByTokens", { db: true }, () => {
  it("returns an empty list for no tokens", async () => {
    expect(await getAttendeesByTokens([])).toEqual([]);
  });

  it("preserves token order, missing entries and repeats", async () => {
    const listing = await createTestListing({ maxAttendees: 10 });

    const { createTestAttendeeDirect } = await import(
      "#test-utils/db-helpers/attendees.ts"
    );
    const { attendee: a1, token: token1 } = await createTestAttendeeDirect(
      listing.id,
      "Tok1",
      "tok1@example.com",
    );
    const { attendee: a2, token: token2 } = await createTestAttendeeDirect(
      listing.id,
      "Tok2",
      "tok2@example.com",
    );

    const results = await getAttendeesByTokens([
      token2,
      "nonexistent",
      token1,
      token2,
    ]);
    expect(results.map((row) => row?.id ?? null)).toEqual([
      a2.id,
      null,
      a1.id,
      a2.id,
    ]);
    // The plaintext token is a placeholder here: the caller already holds the
    // input tokens (this function returns them in the same order), so it fills
    // them in. Lock the placeholder so a mutant that seeds a non-empty string
    // is caught.
    expect(results[0]?.ticket_token).toBe("");
    expect(results[2]?.ticket_token).toBe("");
  });

  it("returns null for missing tokens", async () => {
    const results = await getAttendeesByTokens(["nonexistent"]);
    expect(results.length).toBe(1);
    expect(results[0]).toBeNull();
  });

  it("returns empty bookings for orphaned attendee", async () => {
    const { token } = await attendeeWithoutBookings(
      "Orphan",
      "orphan@test.com",
    );
    const results = await getAttendeesByTokens([token]);
    expect(results[0]).not.toBeNull();
    expect(results[0]!.bookings).toEqual([]);
  });
});
