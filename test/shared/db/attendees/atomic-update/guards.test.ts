import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  applyAttendeeAtomicEdit,
  existingByKeyMap,
} from "#db/attendees/atomic-update.ts";
import { execute, queryOne } from "#db/client.ts";
import { type SqlStatement, sql, sqlLiteral, sqlName } from "#db/sql.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookAttendee } from "#test-utils/db-helpers/attendee-payments.ts";
import { createDailyTestListing } from "#test-utils/db-helpers/listings.ts";
import { givePlan, MONTHLY } from "#test-utils/db-helpers/subscriptions.ts";
import {
  addLine,
  bookForEdit,
  bookOnNewListing,
  expectRejected,
  keepLine,
  twoListings,
} from "./helpers.ts";

const withDatabaseTrigger = async <Result>(
  name: string,
  trigger: SqlStatement,
  run: () => Promise<Result>,
): Promise<Result> => {
  await execute(trigger);
  try {
    return await run();
  } finally {
    await execute(sql`DROP TRIGGER ${sqlName(name)}`);
  }
};

/** Book one quantity-1 line on a fresh ten-seat listing. */
const bookOneLine = (name: string) =>
  bookOnNewListing({ maxAttendees: 10 }, { name, quantity: 1 });

describeWithEnv("db > attendees > atomic edit guards", { db: true }, () => {
  it("uses empty date and zero relationship ids in a standard line key", async () => {
    const { listing, existing } = await bookOneLine("Key");

    expect(existing[0]!.key).toBe(`${listing.id}||0|0`);
  });

  it("clears logistics state when quantity becomes zero", async () => {
    const { listing, attendee, blob, existing } =
      await bookOneLine("No quantity");
    await execute(
      sql`UPDATE listing_attendees
          SET checked_in = 1, start_agent_id = 7, end_agent_id = 8,
              start_time = '09:00', end_time = '10:00',
              start_done = 1, end_done = 1
        WHERE attendee_id = ${attendee.id}`,
    );

    const update = await applyAttendeeAtomicEdit(attendee.id, blob, [
      keepLine(listing.id, existing[0]!.key, { quantity: 0 }),
    ]);

    expect(update.success).toBe(true);
    expect(
      await queryOne(
        sql`SELECT quantity, checked_in, start_agent_id, end_agent_id,
                start_time, end_time, start_done, end_done
           FROM listing_attendees WHERE attendee_id = ${attendee.id}`,
      ),
    ).toEqual({
      checked_in: 0,
      end_agent_id: null,
      end_done: 0,
      end_time: "",
      quantity: 0,
      start_agent_id: null,
      start_done: 0,
      start_time: "",
    });
  });

  it("checks capacity when only the duration changes", async () => {
    const listing = await createDailyTestListing({ maxAttendees: 1 });
    await bookAttendee(listing, { date: "2026-06-02", quantity: 1 });
    const { attendee, blob, existing } = await bookForEdit(listing, {
      date: "2026-06-01",
      durationDays: 1,
      name: "Duration",
      quantity: 1,
    });

    const update = await applyAttendeeAtomicEdit(attendee.id, blob, [
      keepLine(listing.id, existing[0]!.key, {
        date: "2026-06-01",
        durationDays: 2,
      }),
    ]);

    expectRejected(update, "capacity_exceeded", [listing.id]);
  });

  it("refuses a quantity increase if the booking now covers a full second day", async () => {
    const listing = await createDailyTestListing({ maxAttendees: 2 });
    await bookAttendee(listing, { date: "2026-06-02", quantity: 1 });
    const date = "2026-06-01";
    const { attendee, blob, existing } = await bookForEdit(listing, {
      date,
      durationDays: 1,
      name: "One day",
      quantity: 1,
    });
    const [line] = existing;
    if (!line) throw new Error("Expected one booking");
    const update = await withDatabaseTrigger(
      "extend_booking",
      sql`CREATE TRIGGER extend_booking AFTER UPDATE ON attendees
          BEGIN
            UPDATE listing_attendees SET end_at = '2026-06-03T00:00:00.000Z'
            WHERE attendee_id = NEW.id;
          END`,
      () =>
        applyAttendeeAtomicEdit(attendee.id, blob, [
          keepLine(listing.id, line.key, {
            date,
            durationDays: 1,
            quantity: 2,
          }),
        ]),
    );
    expectRejected(update, "booking_changed");
    expect(
      await queryOne(
        sql`SELECT quantity, end_at FROM listing_attendees WHERE attendee_id = ${attendee.id}`,
      ),
    ).toEqual({ end_at: line.booking.end_at, quantity: 1 });
  });

  it("refuses a replacement in the same slot on preserve, update or delete", async () => {
    const { listing1, listing2 } = await twoListings();
    const { attendee, blob, existing } = await bookForEdit(listing1, {
      name: "Original",
      quantity: 1,
    });
    const [line] = existing;
    if (!line) throw new Error("Expected one booking");
    for (const desired of [
      [keepLine(listing1.id, line.key)],
      [keepLine(listing1.id, line.key, { quantity: 2 })],
      [addLine(listing2.id)],
    ]) {
      const outcome = await withDatabaseTrigger(
        "replace_before_edit",
        sql`CREATE TRIGGER replace_before_edit AFTER UPDATE ON attendees
            BEGIN
              DELETE FROM listing_attendees WHERE attendee_id = NEW.id;
              INSERT INTO listing_attendees (listing_id, attendee_id, quantity)
                VALUES (${sqlLiteral(listing1.id)}, NEW.id, 1);
            END`,
        () =>
          applyAttendeeAtomicEdit(attendee.id, blob, desired, {
            allowOverbook: true,
            existingByKey: existingByKeyMap(existing),
          }),
      );
      expectRejected(outcome, "booking_changed");
      expect(
        await queryOne(sql`SELECT id, quantity FROM listing_attendees
        WHERE attendee_id = ${attendee.id}`),
      ).toEqual({ id: line.booking.id, quantity: 1 });
    }
  });

  it("rejects an existing-line key that is no longer stored", async () => {
    const { listing, attendee, blob } = await bookOneLine("Removed line");
    const update = await applyAttendeeAtomicEdit(attendee.id, blob, [
      keepLine(listing.id, "999999:null:0:0"),
    ]);
    expectRejected(update, "booking_changed");
  });

  it("rejects an existing-line update that affects no row", async () => {
    const { listing, attendee, blob, existing } =
      await bookOneLine("Ignored update");

    await expect(
      withDatabaseTrigger(
        "test_ignore_booking_update",
        sql`CREATE TRIGGER test_ignore_booking_update
           BEFORE UPDATE ON listing_attendees
           BEGIN SELECT RAISE(IGNORE); END`,
        () =>
          applyAttendeeAtomicEdit(attendee.id, blob, [
            keepLine(listing.id, existing[0]!.key, { quantity: 2 }),
          ]),
      ),
    ).resolves.toMatchObject({ reason: "booking_changed", success: false });
  });

  it("rejects a new-line insert that affects no row", async () => {
    const { listing1, listing2 } = await twoListings();
    const { attendee, blob, existing } = await bookForEdit(listing1, {
      name: "Ignored insert",
      quantity: 1,
    });

    await expect(
      withDatabaseTrigger(
        "test_take_insert_capacity",
        sql`CREATE TRIGGER test_take_insert_capacity
           AFTER UPDATE ON attendees
           BEGIN
             UPDATE listings SET booked_quantity = max_attendees
              WHERE id = ${sqlLiteral(listing2.id)};
           END`,
        () =>
          applyAttendeeAtomicEdit(attendee.id, blob, [
            keepLine(listing1.id, existing[0]!.key),
            addLine(listing2.id),
          ]),
      ),
    ).resolves.toMatchObject({ reason: "booking_changed", success: false });
  });

  for (const [status, success] of [
    ["active", false],
    ["canceled", true],
  ] as const) {
    it(`a removed line with a ${status} subscription ${success ? "goes" : "stays"}`, async () => {
      const { listing1, listing2 } = await twoListings();
      const { attendee, blob } = await bookForEdit(listing1, {
        name: "Subscriber",
        quantity: 1,
      });
      await givePlan(attendee.id, "sub_edit", { ...MONTHLY, status });

      const update = await applyAttendeeAtomicEdit(attendee.id, blob, [
        addLine(listing2.id),
      ]);

      expect(update).toEqual(
        success
          ? expect.objectContaining({ success: true })
          : {
              listingIds: [listing1.id],
              reason: "subscription_live",
              success: false,
            },
      );
    });
  }

  it("pins quantity and end_at even when allowOverbook is true", async () => {
    const listing = await createDailyTestListing({ maxAttendees: 10 });
    const { attendee, blob, existing } = await bookForEdit(listing, {
      date: "2026-06-01",
      durationDays: 1,
      name: "Overbook Stale",
      quantity: 1,
    });
    const [line] = existing;
    if (!line) throw new Error("Expected one booking");

    const expectStaleOverbook = async (
      triggerName: string,
      triggerSql: ReturnType<typeof sql>,
    ) => {
      const outcome = await withDatabaseTrigger(triggerName, triggerSql, () =>
        applyAttendeeAtomicEdit(
          attendee.id,
          blob,
          [
            keepLine(listing.id, line.key, {
              date: "2026-06-01",
              durationDays: 1,
              quantity: 3,
            }),
          ],
          { allowOverbook: true, existingByKey: existingByKeyMap(existing) },
        ),
      );
      expectRejected(outcome, "booking_changed");
    };

    // Another actor changed quantity from 1 -> 2 before this overbooking edit lands.
    await expectStaleOverbook(
      "bump_qty_overbook",
      sql`CREATE TRIGGER bump_qty_overbook AFTER UPDATE ON attendees
          BEGIN
            UPDATE listing_attendees SET quantity = 2 WHERE attendee_id = NEW.id;
          END`,
    );

    // Another actor extended end_at before a quantity-only overbooking edit lands.
    await expectStaleOverbook(
      "bump_end_overbook",
      sql`CREATE TRIGGER bump_end_overbook AFTER UPDATE ON attendees
          BEGIN
            UPDATE listing_attendees SET end_at = '2026-06-03T00:00:00.000Z'
            WHERE attendee_id = NEW.id;
          END`,
    );
  });

  it("refuses removing a line whose quantity or end_at changed concurrently", async () => {
    const { listing1, listing2 } = await twoListings();
    const { attendee, blob, existing } = await bookForEdit(listing1, {
      name: "Stale Remove",
      quantity: 1,
    });
    const [line] = existing;
    if (!line) throw new Error("Expected one booking");
    const staleRemove = await withDatabaseTrigger(
      "bump_qty_before_delete",
      sql`CREATE TRIGGER bump_qty_before_delete AFTER UPDATE ON attendees
          BEGIN
            UPDATE listing_attendees SET quantity = 4 WHERE attendee_id = NEW.id;
          END`,
      () =>
        applyAttendeeAtomicEdit(attendee.id, blob, [addLine(listing2.id)], {
          allowOverbook: true,
          existingByKey: existingByKeyMap(existing),
        }),
    );
    expectRejected(staleRemove, "booking_changed");
    expect(
      await queryOne(
        sql`SELECT listing_id, quantity FROM listing_attendees WHERE attendee_id = ${attendee.id}`,
      ),
    ).toEqual({ listing_id: listing1.id, quantity: 1 });
  });

  it("refuses a concurrent standard-slot insert without creating a duplicate NULL row", async () => {
    const { listing1, listing2 } = await twoListings();
    const { attendee, blob, existing } = await bookForEdit(listing1, {
      name: "Null Slot Race",
      quantity: 1,
    });
    const outcome = await withDatabaseTrigger(
      "race_insert_standard_slot",
      sql`CREATE TRIGGER race_insert_standard_slot AFTER UPDATE ON attendees
          BEGIN
            INSERT INTO listing_attendees (listing_id, attendee_id, quantity)
              VALUES (${sqlLiteral(listing2.id)}, NEW.id, 1);
          END`,
      () =>
        applyAttendeeAtomicEdit(
          attendee.id,
          blob,
          [keepLine(listing1.id, existing[0]!.key), addLine(listing2.id)],
          { allowOverbook: true, existingByKey: existingByKeyMap(existing) },
        ),
    );
    expectRejected(outcome, "booking_changed");
    expect(
      await queryOne(
        sql`SELECT COUNT(*) AS count FROM listing_attendees
             WHERE attendee_id = ${attendee.id} AND listing_id = ${listing2.id}`,
      ),
    ).toEqual({ count: 0 });
  });

  it("refuses a concurrent dated-slot insert and moved-slot collision with booking_changed", async () => {
    const daily1 = await createDailyTestListing({ maxAttendees: 10 });
    const daily2 = await createDailyTestListing({ maxAttendees: 10 });
    const { attendee, blob, existing } = await bookForEdit(daily1, {
      date: "2026-06-01",
      durationDays: 1,
      name: "Daily Slot Race",
      quantity: 1,
    });
    const [line] = existing;
    if (!line) throw new Error("Expected one booking");

    const racedInsert = await withDatabaseTrigger(
      "race_insert_daily_slot",
      sql`CREATE TRIGGER race_insert_daily_slot AFTER UPDATE ON attendees
          BEGIN
            INSERT INTO listing_attendees
              (listing_id, attendee_id, quantity, start_at, end_at)
              VALUES (${sqlLiteral(daily2.id)}, NEW.id, 1,
                '2026-06-01T00:00:00Z', '2026-06-02T00:00:00.000Z');
          END`,
      () =>
        applyAttendeeAtomicEdit(
          attendee.id,
          blob,
          [
            keepLine(daily1.id, line.key, {
              date: "2026-06-01",
              durationDays: 1,
            }),
            addLine(daily2.id, { date: "2026-06-01", durationDays: 1 }),
          ],
          { existingByKey: existingByKeyMap(existing) },
        ),
    );
    expectRejected(racedInsert, "booking_changed");

    const racedMove = await withDatabaseTrigger(
      "race_move_daily_slot",
      sql`CREATE TRIGGER race_move_daily_slot AFTER UPDATE ON attendees
          BEGIN
            INSERT INTO listing_attendees
              (listing_id, attendee_id, quantity, start_at, end_at)
              VALUES (${sqlLiteral(daily1.id)}, NEW.id, 1,
                '2026-06-02T00:00:00Z', '2026-06-03T00:00:00.000Z');
          END`,
      () =>
        applyAttendeeAtomicEdit(
          attendee.id,
          blob,
          [
            keepLine(daily1.id, line.key, {
              date: "2026-06-02",
              durationDays: 1,
            }),
          ],
          { existingByKey: existingByKeyMap(existing) },
        ),
    );
    expectRejected(racedMove, "booking_changed");
    expect(
      await queryOne(
        sql`SELECT start_at, quantity FROM listing_attendees
             WHERE attendee_id = ${attendee.id}`,
      ),
    ).toEqual({ quantity: 1, start_at: "2026-06-01T00:00:00Z" });
  });
});
