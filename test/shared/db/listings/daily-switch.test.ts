import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { attendeesApi } from "#db/attendees/api.ts";
import { resultsOf, type TxScope, withTransaction } from "#db/client.ts";
import {
  moveUndatedBookingsToDayTx,
  refuseUndatedSwitchTx,
  undatedBookingsForListing,
  wouldBeStaySpanDays,
} from "#db/listings/daily-switch.ts";
import { sql } from "#db/sql.ts";
import { TransactionConflictError } from "#db/transaction-error.ts";
import { t } from "#i18n";
import type { ListingInput } from "#shared/records/listing-fields.ts";
import { expectListingActivityLogContains } from "#test-utils/assertions/requests.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withDbFault } from "#test-utils/db-fault.ts";
import {
  bookAttendee,
  bookedAttendee,
} from "#test-utils/db-helpers/attendee-payments.ts";
import {
  createTestListing,
  listingWithTwoUndatedBookings,
} from "#test-utils/db-helpers/listings.ts";
import {
  emptyResultSet,
  stubResultSet,
} from "#test-utils/db-helpers/result-set.ts";
import {
  createServicingHold,
  getServicingEvent,
} from "#test-utils/servicing.ts";
import type { ListingWithCount } from "#types";

const input = (overrides: Partial<ListingInput> = {}): ListingInput =>
  ({
    customisableDays: false,
    durationDays: 3,
    listingType: "daily",
    name: "Hall",
    ...overrides,
  }) as ListingInput;

/** The booking rows of one listing, with their day windows. */
const rawRows = async (
  listingId: number,
): Promise<
  { attendee_id: number; end_at: string | null; start_at: string | null }[]
> => {
  const { queryAll } = await import("#db/client.ts");
  return queryAll(
    sql`SELECT attendee_id, end_at, start_at FROM listing_attendees WHERE listing_id = ${listingId} ORDER BY attendee_id`,
  );
};

const expectMoveRefused = async (
  listing: Pick<ListingWithCount, "id" | "name">,
  count: number,
  date: string,
): Promise<void> => {
  const refusal = await withTransaction(async (tx) => {
    try {
      await moveUndatedBookingsToDayTx(tx, listing.id, listing.name, date, 1);
      return null;
    } catch (error) {
      if (error instanceof TransactionConflictError) return error.message;
      throw error;
    }
  });
  expect(refusal).toBe(
    t("listings_table.switch_daily_undated_refused", {
      count,
      date,
      name: listing.name,
    }),
  );
};

describeWithEnv("db: listings — the daily switch", { db: true }, () => {
  it("wouldBeStaySpanDays takes one day when customers pick their own", () => {
    expect(wouldBeStaySpanDays(input({ customisableDays: true }))).toBe(1);
    expect(wouldBeStaySpanDays(input({ durationDays: 3 }))).toBe(3);
  });

  it("a quantity-0 ghost line alone never trips the undated guard", async () => {
    const listing = await createTestListing({ maxAttendees: 10 });
    await attendeesApi.createAttendeeAtomic({
      bookings: [{ listingId: listing.id, quantity: 0 }],
      email: "ghost@example.com",
      name: "Ghost",
    });
    await withTransaction(async (tx) => {
      const refusal = await refuseUndatedSwitchTx(tx, listing.id, "daily");
      expect(refusal).toBeNull();
    });
  });

  it("a move on a listing with no undated bookings dates nothing and returns zero", async () => {
    const listing = await createTestListing({ maxAttendees: 10 });
    await bookAttendee(listing, { date: "2026-10-01", quantity: 2 });
    const moved = await withTransaction((tx) =>
      moveUndatedBookingsToDayTx(tx, listing.id, listing.name, "2026-11-05", 1),
    );
    expect(moved).toBe(0);
    const rows = await rawRows(listing.id);
    expect(rows[0]!.start_at).toBe("2026-10-01T00:00:00Z");
  });

  it("does not report a constraint failure on a service hold move as a full day", async () => {
    const { event, listing } = await createServicingHold();
    await expect(
      withDbFault(
        sql`CREATE TRIGGER bad_move BEFORE UPDATE ON listing_attendees
             BEGIN
               INSERT INTO listing_attendees (listing_id, attendee_id, quantity)
               VALUES (NULL, NEW.attendee_id, 1);
             END`,
        "bad_move",
        () =>
          withTransaction((tx) =>
            moveUndatedBookingsToDayTx(
              tx,
              listing.id,
              listing.name,
              "2099-04-04",
              1,
            ),
          ),
      ),
    ).rejects.toThrow(
      "NOT NULL constraint failed: listing_attendees.listing_id",
    );
    expect(await getServicingEvent(event.id)).toEqual(event);
  });

  it("a batch failure that is not the capacity guard propagates untouched", async () => {
    const listing = await createTestListing({ maxAttendees: 10 });
    await bookAttendee(listing, { quantity: 2 });
    // A scripted transaction: the row read answers with the undated booking,
    // the move's own batch then fails for a reason that is no capacity
    // refusal, and a log write after it would fail with another message.
    let call = 0;
    const scriptedTx: TxScope = {
      batch: () => {
        call += 1;
        if (call === 1) {
          return Promise.resolve(
            resultsOf([
              stubResultSet([
                {
                  attendeeId: 1,
                  endAt: null,
                  id: 1,
                  packageGroupId: 0,
                  parentListingId: 0,
                  quantity: 2,
                },
              ]),
            ]),
          );
        }
        if (call === 2) {
          return Promise.reject(new Error("the database stopped responding"));
        }
        return Promise.reject(new Error("the log write failed"));
      },
      execute: () => Promise.reject(new Error("the log write failed")),
    };
    let failure: unknown = null;
    try {
      await moveUndatedBookingsToDayTx(
        scriptedTx,
        listing.id,
        listing.name,
        "2026-11-05",
        1,
      );
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toHaveProperty(
      "message",
      "the database stopped responding",
    );
  });

  it("the move reads its rows through the transaction it is given", async () => {
    const listing = await listingWithTwoUndatedBookings();
    // A transaction that answers every read with no rows: the move must take
    // its row set from it, never from a read outside the transaction — a
    // lagging replica read would strand a booking dayless behind the flip.
    const emptyTx: TxScope = {
      batch: () => Promise.resolve(resultsOf([emptyResultSet()])),
      execute: () =>
        Promise.reject(new Error("the move must not write outside its batch")),
    };
    const moved = await moveUndatedBookingsToDayTx(
      emptyTx,
      listing.id,
      listing.name,
      "2026-11-05",
      1,
    );
    expect(moved).toBe(0);
  });

  it("a committed two-row move logs the plural count", async () => {
    const listing = await listingWithTwoUndatedBookings();
    await withTransaction((tx) =>
      moveUndatedBookingsToDayTx(tx, listing.id, listing.name, "2026-11-05", 1),
    );
    await expectListingActivityLogContains(
      listing.id,
      "moved 2 bookings to 2026-11-05",
    );
  });

  it("undatedBookingsForListing reads the rows a switch must date", async () => {
    const listing = await listingWithTwoUndatedBookings();
    // A dated row and a quantity-0 ghost line are neither of them undated
    // bookings: one already holds a day, the other books nothing.
    await bookAttendee(listing, {
      date: "2026-10-01",
      email: "z@example.com",
      name: "Z",
    });
    await attendeesApi.createAttendeeAtomic({
      bookings: [{ listingId: listing.id, quantity: 0 }],
      email: "ghost@example.com",
      name: "Ghost",
    });

    const undated = await undatedBookingsForListing(listing.id);
    expect(undated).toHaveLength(2);
    expect(undated.map((row) => row.quantity).sort()).toEqual([2, 3]);
    expect((await rawRows(listing.id)).length).toBe(4);
  });

  it("moveUndatedBookingsToDayTx dates every row under the stay span", async () => {
    const listing = await listingWithTwoUndatedBookings();
    const moved = await withTransaction((tx) =>
      moveUndatedBookingsToDayTx(tx, listing.id, listing.name, "2026-11-05", 2),
    );
    expect(moved).toBe(2);
    const rows = await rawRows(listing.id);
    for (const row of rows) {
      expect(row.start_at).toBe("2026-11-05T00:00:00Z");
      expect(row.end_at).toBe("2026-11-07T00:00:00.000Z");
    }
  });

  it("a move onto a full day refuses and writes nothing", async () => {
    const listing = await createTestListing({ maxAttendees: 2 });
    await bookAttendee(listing, { quantity: 2 });
    const { queryAll } = await import("#db/client.ts");
    // Widen the cap for the setup booking, then take it away again: the day
    // the move targets can hold none of the undated bookings.
    await queryAll(
      sql`UPDATE listings SET max_attendees = 3 WHERE id = ${listing.id}`,
    );
    await bookAttendee(listing, {
      date: "2026-11-05",
      email: "z@example.com",
      name: "Z",
    });
    await queryAll(
      sql`UPDATE listings SET max_attendees = 2 WHERE id = ${listing.id}`,
    );

    await expectMoveRefused(listing, 2, "2026-11-05");
    const rows = await rawRows(listing.id);
    // The refused move left the one undated booking alone: still no day, and
    // the dated booking still holds the day it held.
    const undated = rows.filter((row) => row.start_at === null);
    expect(undated).toHaveLength(1);
    expect(
      rows.filter((row) => row.start_at === "2026-11-05T00:00:00Z"),
    ).toHaveLength(1);
  });

  it("refuseUndatedSwitchTx refuses a bare switch and passes everything else", async () => {
    const listing: ListingWithCount = await createTestListing({
      maxAttendees: 2,
    });
    await bookAttendee(listing, { quantity: 1 });

    // An ordinary save of a standard listing is never the gate's business.
    const standard = await withTransaction((tx) =>
      refuseUndatedSwitchTx(tx, listing.id, "standard"),
    );
    expect(standard).toBeNull();

    const refusal = await withTransaction((tx) =>
      refuseUndatedSwitchTx(tx, listing.id, "daily"),
    );
    expect(refusal).toBe(
      t("listings_table.switch_daily_undated_guard", { count: 1 }),
    );

    // The same listing already daily is not a switch at all.
    await withTransaction(async (tx) => {
      await tx.execute(
        sql`UPDATE listings SET listing_type = 'daily' WHERE id = ${listing.id}`,
      );
    });
    const daily = await withTransaction((tx) =>
      refuseUndatedSwitchTx(tx, listing.id, "daily"),
    );
    expect(daily).toBeNull();
  });

  it("a committed move logs the exact count inside its transaction", async () => {
    const listing = await createTestListing({ maxAttendees: 10 });
    await bookAttendee(listing, { quantity: 2 });
    await withTransaction((tx) =>
      moveUndatedBookingsToDayTx(tx, listing.id, listing.name, "2026-11-05", 1),
    );
    await expectListingActivityLogContains(
      listing.id,
      "moved 1 booking to 2026-11-05",
    );
  });

  it("refuses moving an undated row onto a date the same attendee already occupies", async () => {
    const listing = await createTestListing({ maxAttendees: 10 });
    const attendee = bookedAttendee(
      await bookAttendee(listing, {
        date: "2026-11-05",
        quantity: 1,
      }),
    );
    const { execute } = await import("#db/client.ts");
    await execute(
      sql`INSERT INTO listing_attendees (listing_id, attendee_id, quantity)
          VALUES (${listing.id}, ${attendee.id}, 2)`,
    );
    await expectMoveRefused(listing, 2, "2026-11-05");
    expect(await rawRows(listing.id)).toHaveLength(2);
  });
});
