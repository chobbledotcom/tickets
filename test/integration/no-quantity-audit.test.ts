/**
 * Reader/writer audit for the no-quantity (quantity = 0) sentinel: the
 * customer-facing token flows, the success/reservation pages, the bulk-email
 * recipient queries, and the logistics run sheet all exclude or refuse
 * quantity-0 lines, while admin record views keep them.
 */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { attendeesApi } from "#db/attendees/api.ts";
import {
  getAllAttendeePiiBlobs,
  getAttendeePiiBlobForToken,
  getAttendeePiiBlobsForListings,
} from "#db/attendees/pii.ts";
import { hasActiveBookingLine } from "#db/attendees/queries.ts";
import { getDb } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import {
  readUserRunSheet,
  setLegDone,
} from "#features/logistics/run-sheet-db.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import {
  type AggregateRows,
  seedAggregateRows,
} from "#test-utils/db/aggregate-trigger-cases.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendeeWithToken } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { assignOwnerAgents } from "#test-utils/deliveries.ts";

/** Make the attendee's single line a quantity-0 sentinel (price 0, invariant). */
const ghostLine = (attendeeId: number): Promise<unknown> =>
  getDb().execute(
    sql`UPDATE listing_attendees SET quantity = 0 WHERE attendee_id = ${attendeeId}`,
  );

describeWithEnv("no-quantity audit > token flows", { db: true }, () => {
  it("a quantity-0-only token returns not-found on /t and /t/svg", async () => {
    const { attendee, token } = await createTestAttendeeWithToken(
      "Ghost",
      "ghost@test.com",
    );
    await ghostLine(attendee.id);

    expect((await awaitTestRequest(`/t/${token}`)).status).toBe(404);
    expect((await awaitTestRequest(`/t/${token}/svg`)).status).toBe(404);
  });

  it("a mixed attendee's ticket shows only the real listing", async () => {
    const real = await createTestListing({
      maxAttendees: 50,
      name: "RealShow",
    });
    const ghost = await createTestListing({
      maxAttendees: 50,
      name: "GhostShow",
    });
    const result = await attendeesApi.createAttendeeAtomic({
      allowOverbook: true,
      bookings: [
        { listingId: real.id, quantity: 1 },
        { listingId: ghost.id, quantity: 0 },
      ],
      email: "mixed@test.com",
      name: "Mixed",
      source: "admin",
    });
    if (!result.success) throw new Error("setup");

    const body = await (
      await awaitTestRequest(`/t/${result.attendees[0]!.ticket_token}`)
    ).text();
    assertStringIncludes(body, "RealShow");
    assert(!body.includes("GhostShow"));
  });

  it("the reservation success page drops the CTA for a ghost-only token", async () => {
    const { attendee, token } = await createTestAttendeeWithToken(
      "Resv",
      "resv@test.com",
    );
    await ghostLine(attendee.id);

    const body = await (
      await awaitTestRequest(`/ticket/reserved?tokens=${token}`)
    ).text();
    // No "booking confirmed" CTA linking to a /t URL that would 404.
    assert(!body.includes(`/t/${token}`));
  });

  it("the reservation success page keeps the CTA for a real-line token", async () => {
    // Mirror of the ghost case: an attendee that keeps its real (quantity ≥ 1)
    // line is verified, so the success page DOES link to its /t ticket URL.
    const { token } = await createTestAttendeeWithToken(
      "Real",
      "real@test.com",
    );

    const body = await (
      await awaitTestRequest(`/ticket/reserved?tokens=${token}`)
    ).text();
    assertStringIncludes(body, `/t/${token}`);
  });

  it("the payment success page rejects a ghost-only token", async () => {
    const { attendee, token } = await createTestAttendeeWithToken(
      "Pay",
      "pay@test.com",
    );
    await ghostLine(attendee.id);

    const body = await (
      await awaitTestRequest(`/payment/success?tokens=${token}`)
    ).text();
    assert(!body.includes(`/t/${token}`));
  });
});

describeWithEnv("no-quantity audit > attachment auth", { db: true }, () => {
  /** Create a one-line attendee of the given quantity; resolve its line's active
   * (real-booking) status against the exact listing. */
  const lineIsActive = async (quantity: number): Promise<boolean> => {
    const listing = await createTestListing({ maxAttendees: 50 });
    const result = await attendeesApi.createAttendeeAtomic({
      allowOverbook: true,
      bookings: [{ listingId: listing.id, quantity }],
      email: `q${quantity}@test.com`,
      name: "Q",
      source: "admin",
    });
    if (!result.success) throw new Error("setup");
    return hasActiveBookingLine(result.attendees[0]!.id, listing.id);
  };

  it("hasActiveBookingLine ignores quantity-0 rows", async () => {
    expect(await lineIsActive(0)).toBe(false);
  });

  it("hasActiveBookingLine is true for a real line", async () => {
    expect(await lineIsActive(1)).toBe(true);
  });
});

describeWithEnv(
  "no-quantity audit > bulk email recipients",
  { db: true },
  () => {
    it("excludes a quantity-0-only attendee from the listing and all audiences", async () => {
      const listing = await createTestListing({ maxAttendees: 50 });
      const real = await attendeesApi.createAttendeeAtomic({
        bookings: [{ listingId: listing.id, quantity: 1 }],
        email: "real@test.com",
        name: "Real",
      });
      const ghost = await createTestAttendeeWithToken(
        "Ghost",
        "ghost@test.com",
        {},
      );
      await ghostLine(ghost.attendee.id);
      if (!real.success) throw new Error("setup");

      // Only the real attendee's blob appears in the listing audience and "all".
      expect((await getAttendeePiiBlobsForListings([listing.id])).length).toBe(
        1,
      );
      expect((await getAllAttendeePiiBlobs()).length).toBe(1);
      // The ghost-only attendee's single-attendee target resolves to no recipient.
      expect(await getAttendeePiiBlobForToken(ghost.token)).toBeNull();
    });
  },
);

describeWithEnv("no-quantity audit > logistics", { db: true }, () => {
  const AGENT = 7;

  /** Booking rows carry the same agent on both logistics legs. */
  const logisticsRows: AggregateRows = {
    parent: "listing_id",
    table: "listing_attendees",
    values: {
      end_agent_id: AGENT,
      end_at: "2026-07-02T00:00:00Z",
      start_agent_id: AGENT,
      start_at: "2026-07-01T00:00:00Z",
    },
  };

  it("the run sheet and setLegDone exclude a quantity-0 line", async () => {
    const listing = await createTestListing({ maxAttendees: 50 });
    // Attendee 1 holds the real line; attendee 2 holds the quantity-0 ghost.
    await seedAggregateRows(logisticsRows, listing.id, [
      [1, 2],
      [2, 0],
    ]);

    const owner = await assignOwnerAgents([AGENT]);
    const { legs } = await readUserRunSheet(owner, ["2026-07-01"], false);
    // Only the real line's drop-off leg appears (the ghost is excluded).
    expect(
      legs.filter((l) => l.kind === "start").map((l) => l.attendeeId),
    ).toEqual([1]);

    // setLegDone refuses the ghost line even with the right agent.
    expect(
      await setLegDone(2, listing.id, "start", "2026-07-01", true, [AGENT]),
    ).toBe(false);
    expect(
      await setLegDone(1, listing.id, "start", "2026-07-01", true, [AGENT]),
    ).toBe(true);
  });
});
