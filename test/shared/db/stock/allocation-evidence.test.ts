import { assertEquals, assertIsError } from "@std/assert";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { BOOKING_STOCK_CONFLICT } from "#db/transaction-error.ts";
import { requiredMapValue } from "#fp";
import { tryResultAsync } from "#shared/result.ts";
import {
  conflict,
  reviewPath,
} from "#test/blackbox/admin-api/stock-reservations.ts";
import {
  addItem,
  errorOf,
  itemBody,
  itemRefusal,
  link,
  moveItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { reserveForm } from "#test/blackbox/stock/reservations.ts";
import {
  type Booking,
  cancel,
  expectedClaim,
  prepareBookings,
  reserve,
} from "#test/shared/db/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  expectStockChanges,
  observedSteps,
} from "#test-utils/observed-steps.ts";
import { runWrite } from "#test-utils/raw-db.ts";

/** Exercise the trigger itself. The normal order edit can refuse before SQL. */
const zeroTickets = async (id: number) => {
  const result = await tryResultAsync(() =>
    runWrite(sql`UPDATE listing_attendees SET quantity = 0 WHERE id = ${id}`),
  );
  if (!result.ok) assertIsError(result.error, Error, BOOKING_STOCK_CONFLICT);
  return result.ok ? "written" : "refused";
};

type Command =
  | readonly ["reserve" | "cancel" | "otherCustomer", Booking]
  | readonly ["retry" | "checkout" | "zero", 1];

const observeAllocations = async (commands: readonly Command[]) => {
  const room = await stockRoom();
  const { api, app, listing } = room;
  const unit = await addItem(api, itemBody(room));
  await link(api, listing.id, unit, 1);
  const { orders, stored } = await prepareBookings(room, unit.id);
  const form = (booking: Booking) =>
    reserveForm(app, orders[booking].attendee_id, unit.sku);
  const original = { 1: await form(1), 2: await form(2) };
  const read = async () => {
    const { bookings, claim, history, rows, stock } = await stored();
    const { quantity, revision, status } = requiredMapValue(stock, unit.id);
    return {
      claim,
      state: {
        claims: history(unit.id),
        quantity,
        revision,
        rows: rows.length,
        status,
        tickets: bookings.map((row) => row.quantity),
      },
    };
  };
  return observedSteps(read, async ([action, booking]: Command, before) => {
    const order = orders[booking];
    const { claims, revision } = before.state;
    switch (action) {
      case "zero":
        return zeroTickets(order.listing_attendee_id);
      case "checkout": {
        const answer = await moveItem(api, unit.id, "check_out", revision);
        assertEquals(errorOf(answer), itemRefusal("has_reservation"));
        return "has_reservation";
      }
      case "retry":
        return reserve(app, original[booking], 1);
      case "reserve": {
        // A fresh review must also refuse: an old form alone can fail on revision.
        if (claims.some((row) => row.status === "reserved")) {
          assertEquals(conflict(await api.post(reviewPath, order)), []);
          return reserve(app, original[booking], 1);
        }
        const request =
          claims.length === 0 ? original[booking] : await form(booking);
        return reserve(app, request, 1);
      }
      case "otherCustomer":
      case "cancel": {
        const claim = before.claim(unit.id);
        return cancel(
          api,
          order,
          claim,
          action === "otherCustomer"
            ? claim.listingAttendeeId
            : order.listing_attendee_id,
        );
      }
    }
  })(commands);
};

const initial = {
  claims: [],
  quantity: 1,
  revision: 1,
  rows: 0,
  status: "available" as const,
  tickets: [1, 1],
};

describeWithEnv("Unit reservation storage", { db: true }, () => {
  it("protects a reserved unit and its ticket, rejects an old form after cancellation and keeps both bookings' history", async () => {
    const first = expectedClaim(1, 1, 1);
    const released = expectedClaim(1, 1, 1, true);
    const second = expectedClaim(2, 1, 3);
    const returned = expectedClaim(2, 1, 3, true);
    await expectStockChanges(observeAllocations, initial, [
      [["reserve", 1], "written", { claims: [first], revision: 2, rows: 1 }],
      [["reserve", 2], "refused"],
      [["cancel", 2], "refused"],
      [["otherCustomer", 2], "refused"],
      [["zero", 1], "refused"],
      [["checkout", 1], "has_reservation"],
      [["cancel", 1], "written", { claims: [released], revision: 3 }],
      [["retry", 1], "refused"],
      [
        ["reserve", 2],
        "written",
        { claims: [released, second], revision: 4, rows: 2 },
      ],
      [["cancel", 2], "written", { claims: [released, returned], revision: 5 }],
      [["zero", 1], "written", { tickets: [0, 1] }],
    ]);
  });

  it("allows the first booking to change when only the second reserved the unit", async () => {
    const claims = [expectedClaim(2, 1, 1)];
    await expectStockChanges(observeAllocations, initial, [
      [["reserve", 2], "written", { claims, revision: 2, rows: 1 }],
      [["reserve", 1], "refused"],
      [["cancel", 1], "refused"],
      [["otherCustomer", 1], "refused"],
      [["zero", 1], "written", { tickets: [0, 1] }],
      [
        ["cancel", 2],
        "written",
        { claims: [expectedClaim(2, 1, 1, true)], revision: 3 },
      ],
    ]);
  });
});
