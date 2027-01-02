import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { attendeeNamesPart } from "#db/attendees/queries.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { withTestSession } from "#test-utils/session.ts";

describeWithEnv("db > attendee names", { db: true }, () => {
  it("decrypts the name for the given attendee id", async () => {
    const listing = await createTestListing({ maxAttendees: 10 });
    const attendee = await createTestAttendee(
      listing.id,
      listing.slug,
      "Grace Hopper",
      "grace@example.com",
    );

    const names = await withTestSession(() =>
      readTestPart(attendeeNamesPart([attendee.id])),
    );

    expect(names.get(attendee.id)).toBe("Grace Hopper");
  });

  it("returns an empty map for no ids", async () => {
    // Runs outside withTestSession: succeeds only when no key is requested.
    const names = await readTestPart(attendeeNamesPart([]));
    expect(names).toEqual(new Map());
  });
});
