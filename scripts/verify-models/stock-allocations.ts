import { assertIsError } from "@std/assert";
import { execute } from "#db/client.ts";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { transitionStockItem } from "#db/stock/items.ts";
import {
  changeReservation,
  reviewedUnit,
} from "#db/stock/reservation-command.ts";
import { BOOKING_STOCK_CONFLICT } from "#db/transaction-error.ts";
import { insertInto, update } from "#db/write.ts";
import {
  addItem,
  openStockSite,
} from "#scripts/verify-models/stock-fixtures.ts";
import {
  beforeAfterFields,
  linkTrailModel,
  observedSteps,
  stockTrail,
} from "#scripts/verify-models/stock-link-model.ts";
import { newListing } from "#scripts/verify-models/stock-listing-observed.ts";
import { seedBooking } from "#scripts/verify-models/subscriptions/environment.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { tryResultAsync } from "#shared/result.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";

/* jscpd:ignore-start -- static data, not code */
const fields = {
  ...beforeAfterFields({
    active: "Int",
    cancelled: "Int",
    owner: "Int",
    quantity: "Int",
    revision: "Int",
    status: "Str",
    tickets: "Int",
  }),
  action: "Str",
  booking: "Int",
  outcome: "Str",
} as const;
type Command = readonly [
  "reserve" | "cancel" | "retry" | "checkout" | "zero",
  1 | 2,
];
const first = ["reserve", 1] as const;
const compete = ["reserve", 2] as const;
const wrong = ["cancel", 2] as const;
const zero = ["zero", 1] as const;
const checkout = ["checkout", 1] as const;
const release = ["cancel", 1] as const;
const retry = ["retry", 1] as const;
const trail: readonly Command[] = [
  first,
  compete,
  wrong,
  zero,
  checkout,
  release,
  retry,
  ["reserve", 2],
  ["cancel", 2],
  ["zero", 1],
];
/* jscpd:ignore-end */

const stored = async () => {
  const [items, bookings, claims] = await readBatchPrimary([
    from(tables.stock_items).pick("status", "quantity", "revision"),
    from(tables.listing_attendees).where({ id: 1 }).pick("quantity"),
    from(tables.stock_allocations).pick(
      "id",
      "listingAttendeeId",
      "revision",
      "status",
    ),
  ]);
  const active = claims.filter((row) => row.status === "reserved");
  return {
    current: active[0],
    state: {
      ...firstOf(items, "Missing unit")[0],
      active: active.length,
      cancelled: claims.length - active.length,
      owner: active[0]?.listingAttendeeId ?? 0,
      tickets: firstOf(bookings, "Missing first booking")[0].quantity,
    },
  };
};

/** Even a second request with a current item revision must fail. */
const reserve = (stockItemId: number, bookingId: number, revision: number) => {
  const day = parseDateStringOrThrow("2027-01-01", "model day");
  const review = reviewedUnit({
    attendeeId: bookingId,
    bookingId,
    date: "",
    endAt: null,
    listingId: 1,
    quantity: 1,
    startAt: null,
    window: { day, firstDay: null, lastDay: null },
  });
  const choice = review({
    eligible: true,
    held: 0,
    id: stockItemId,
    reserved: false,
    revision,
    status: "available",
  });
  return {
    action: "reserve",
    bookingId,
    reserveKey: requireValue(choice.reserveKey, "Missing unit choice"),
    stockItemId,
  } as const;
};

const zeroTickets = async () => {
  const change = update(tables.listing_attendees, { quantity: 0 }).where({
    id: 1,
  });
  const result = await tryResultAsync(() => execute(change));
  if (!result.ok) assertIsError(result.error, Error, BOOKING_STOCK_CONFLICT);
  return verdict(result.ok);
};

const verdict = (ok: boolean) => (ok ? "written" : "refused");

const observe = stockTrail<Command, "wrongOwner">()(
  async (commands, faultFor) => {
    await newListing("model");
    const site = await openStockSite();
    const unit = await addItem("A", site.id);
    for (const id of [1, 2])
      await seedBooking({ attendeeId: id, id, listingId: 1, quantity: 1 });
    await execute(
      insertInto(tables.stock_item_listings, {
        listingId: 1,
        quantityRequired: 1,
        stockItemId: unit.id,
      }),
    );
    const original = reserve(unit.id, 1, unit.revision);
    const send = (
      command: Command,
      before: Awaited<ReturnType<typeof stored>>,
    ) => {
      const [action, booking] = command;
      const { revision } = before.state;
      switch (action) {
        case "zero":
          return zeroTickets();
        case "checkout":
          return transitionStockItem(unit.id, {
            event: "check_out",
            revision,
          }).then((result) => verdict(result.ok));
        case "retry":
          return changeReservation(booking, original);
        case "reserve":
          return changeReservation(
            booking,
            reserve(unit.id, booking, revision),
          );
        case "cancel": {
          const claim = requireValue(before.current, "No unit to cancel");
          const bookingId = faultFor(command)
            ? claim.listingAttendeeId
            : booking;
          return changeReservation(bookingId, {
            action,
            bookingId,
            reservationId: claim.id,
            revision: claim.revision,
          });
        }
      }
    };
    return observedSteps(stored, async (command: Command, before) => ({
      action: command[0],
      booking: command[1],
      outcome: await send(command, before),
    }))(commands);
  },
);

export const stockAllocationModel = linkTrailModel({
  factSet: "CommandFacts",
  fields,
  initialFault: { beforeActive: 2 },
  moduleName: "StockAllocationsData",
  observe,
  patches: {
    debit: [first, { afterQuantity: 0 }],
    double: [compete, { afterActive: 2, outcome: "written" }],
    lost: [release, { afterCancelled: 0 }],
    remove: [zero, { afterTickets: 0, outcome: "written" }],
    stale: [retry, { afterActive: 1, afterOwner: 1, outcome: "written" }],
    steal: [checkout, { afterStatus: "checked_out", outcome: "written" }],
  },
  trail,
  victims: { wrongOwner: wrong },
});
