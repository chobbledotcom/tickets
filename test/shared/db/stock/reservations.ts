import { assertEquals, assertIsError, assertRejects } from "@std/assert";
import type * as v from "valibot";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { BOOKING_STOCK_CONFLICT } from "#db/transaction-error.ts";
import { byId, requiredMapValue } from "#fp";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { tryResultAsync } from "#shared/result.ts";
import { reservationApi } from "#shared/stock/reservation-wire.ts";
import {
  bookingRequest,
  cancelPath,
  conflict,
  holdRef,
  path,
  reviewPath,
  saved,
} from "#test/blackbox/admin-api/stock-reservations.ts";
import { type Api, expectJson } from "#test/blackbox/api.ts";
import type { App } from "#test/blackbox/driver.ts";
import { addBooking } from "#test/blackbox/seed.ts";
import { placeHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  attach,
  errorOf,
  itemBody,
  itemRefusal,
  link,
  moveItem,
  type StockRoom,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import {
  type ReservationForm,
  reserveForm,
} from "#test/blackbox/stock/reservations.ts";
import { observedSteps } from "#test/shared/db/stock/changes.ts";
import { withDbFault } from "#test-utils/db-fault.ts";
import { runWrite } from "#test-utils/raw-db.ts";

type Booking = 1 | 2;
type Order = { attendee_id: number; listing_attendee_id: number };

const prepareBookings = async ({ api, listing }: StockRoom, itemId: number) => {
  const book = async (name: string) => {
    const id = await addBooking(api, listing, { name });
    return bookingRequest(api, id, itemId);
  };
  const orders = { 1: await book("Ada"), 2: await book("Ben") };
  const numbers = new Map([
    [orders[1].listing_attendee_id, 1],
    [orders[2].listing_attendee_id, 2],
  ]);
  return { numbers, orders };
};

/** Cancellation changes the claim revision, not the original item revision. */
export const expectedClaim = (
  booking: Booking,
  quantity: number,
  itemRevision: number,
  cancelled = false,
) => ({
  booking,
  firstDay: null,
  itemRevision,
  lastDay: null,
  quantity,
  revision: cancelled ? 2 : 1,
  status: cancelled ? ("cancelled" as const) : ("reserved" as const),
});

/** The API omits the original item revision, physical status and closed holds. */
const stored = async (numbers: ReadonlyMap<number, number>) => {
  const [items, bookings, rows, holds] = await readBatchPrimary([
    from(tables.stock_items).pick("id", "status", "quantity", "revision"),
    from(tables.listing_attendees).sortedBy("id").pick("id", "quantity"),
    from(tables.stock_allocations)
      .sortedBy("id")
      .pick(
        "id",
        "itemRevision",
        "listingAttendeeId",
        "quantity",
        "revision",
        "status",
        "stockItemId",
        "firstDay",
        "lastDay",
      ),
    from(tables.stock_holds).pick(
      "id",
      "revision",
      "quantity",
      "stockItemId",
      "heldFor",
      "outcome",
      "allocationId",
    ),
  ]);
  assertEquals(
    bookings.map((row) => row.id),
    [...numbers.keys()],
  );
  const stock = byId(items);
  const history = (id: number) =>
    rows
      .filter((row) => row.stockItemId === id)
      .map(
        ({
          listingAttendeeId,
          itemRevision,
          quantity,
          revision,
          status,
          firstDay,
          lastDay,
        }) => ({
          booking: requiredMapValue(numbers, listingAttendeeId),
          firstDay,
          itemRevision,
          lastDay,
          quantity,
          revision,
          status,
        }),
      );
  const claim = (item: number, owner?: Order) =>
    requireValue(
      rows.find(
        (row) =>
          row.status === "reserved" &&
          row.stockItemId === item &&
          (!owner || row.listingAttendeeId === owner.listing_attendee_id),
      ),
      "Missing live reservation",
    );
  return { bookings, claim, history, holds, items, rows, stock };
};

const reserve = async (
  app: App,
  form: ReservationForm,
  quantity: number,
  kit = false,
) => {
  const response = await app.postRaw(form.path, {
    ...form.fields,
    includeKit: kit ? "1" : null,
    quantity: String(quantity),
  });
  if (response.status === 409) return "refused";
  assertEquals(response.status, 302);
  return "written";
};

const cancel = async (
  api: Api,
  order: Order,
  claim: { id: number; revision: number },
  booking = order.listing_attendee_id,
) => {
  const response = await api.post(cancelPath, {
    attendee_id: order.attendee_id,
    listing_attendee_id: booking,
    reservation_id: claim.id,
    revision: claim.revision,
  });
  if (response.status === 409) {
    conflict(response);
    return "refused";
  }
  const { reservations } = expectJson(
    response,
    200,
    reservationApi.cancelReservation.responseSchema,
  );
  assertEquals(
    reservations.map((row) => row.id),
    [claim.id],
  );
  return "written";
};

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

export const observeAllocations = async (commands: readonly Command[]) => {
  const room = await stockRoom();
  const { api, app, listing } = room;
  const unit = await addItem(api, itemBody(room));
  await link(api, listing.id, unit, 1);
  const { numbers, orders } = await prepareBookings(room, unit.id);
  const form = (booking: Booking) =>
    reserveForm(app, orders[booking].attendee_id, unit.sku);
  const original = { 1: await form(1), 2: await form(2) };
  const read = async () => {
    const { bookings, claim, history, rows, stock } = await stored(numbers);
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

/** Fail the final write only after the transaction has both reservations. */
const failTransferWrite = async (send: () => Promise<unknown>) => {
  await withDbFault(
    sql`CREATE TRIGGER fail_stock_transfer BEFORE UPDATE OF outcome ON stock_holds
        WHEN NEW.outcome = 'transferred' AND
          (SELECT COUNT(*) FROM stock_allocations AS allocation
           WHERE allocation.status = 'reserved' AND allocation.listing_attendee_id =
             (SELECT root.listing_attendee_id FROM stock_allocations AS root
              WHERE root.id = NEW.allocation_id)) = 2
        BEGIN SELECT RAISE(ABORT, 'hold transfer failed'); END`,
    "fail_stock_transfer",
    () => assertRejects(send, Error, "hold transfer failed"),
  );
  return "aborted";
};

const transferKit = async (
  api: Api,
  body: v.InferOutput<typeof reservationApi.reviewReservation.bodySchema>,
  leadId: number,
  fail: boolean,
) => {
  const review = await api.post(reviewPath, body);
  if (review.status === 409) {
    conflict(review);
    return "refused";
  }
  const { review_key } = expectJson(
    review,
    200,
    reservationApi.reviewReservation.responseSchema,
  );
  const send = () => api.post(path, { ...body, review_key });
  if (fail) return failTransferWrite(send);
  const ids = saved(await send()).map((row) => row.stock_item_id);
  assertEquals(
    ids.toSorted((a, b) => a - b),
    [body.stock_item_id, leadId],
  );
  return "written";
};

type KitRequest =
  | readonly [
      "kit" | "lamp" | "lead" | "transfer" | "failTransfer",
      Booking,
      number,
    ]
  | readonly ["hold", number]
  | readonly ["cancelLamp" | "cancelLead", Booking];

export const observeKitReservations = async (
  commands: readonly KitRequest[],
) => {
  const room = await stockRoom();
  const { api, app } = room;
  const lamp = await addBulkItem(room, {
    item_kind: "primary",
    name: "Lamp",
    quantity: 3,
    sku: "LAMP",
  });
  const lead = await addBulkItem(room, {
    item_kind: "primary",
    name: "Lead",
    quantity: 4,
    sku: "LEAD",
  });
  await attach(api, lamp, lead, 2);
  const { numbers, orders } = await prepareBookings(room, lamp.id);
  const read = async () => {
    const { claim, history, holds, items, rows, stock } = await stored(numbers);
    const lamps = requiredMapValue(stock, lamp.id);
    const leads = requiredMapValue(stock, lead.id);
    const destinations = byId(
      rows.filter((row) => row.stockItemId === lamp.id),
    );
    return {
      claim,
      holds,
      lamps,
      state: {
        available: items.every((item) => item.status === "available"),
        holds: holds.map((hold) => ({
          heldFor: hold.heldFor,
          lamp: hold.stockItemId === lamp.id,
          outcome: hold.outcome,
          quantity: hold.quantity,
          revision: hold.revision,
          transferredTo:
            hold.allocationId === null
              ? null
              : requiredMapValue(destinations, hold.allocationId).itemRevision,
        })),
        lampStock: lamps.quantity,
        lamps: history(lamp.id),
        lampVersion: lamps.revision,
        leadStock: leads.quantity,
        leads: history(lead.id),
        leadVersion: leads.revision,
        rows: rows.length,
      },
    };
  };
  return observedSteps(read, async (command: KitRequest, before) => {
    if (command[0] === "hold") {
      await placeHold(api, before.lamps, "Stage", undefined, command[1]);
      return "written";
    }
    const [action, booking, quantity] = command;
    const order = orders[booking];
    switch (action) {
      case "transfer":
      case "failTransfer": {
        const [hold] = firstOf(before.holds, "Missing hold for the lamps");
        const body = {
          ...order,
          hold: holdRef(hold),
          include_kit: true,
          quantity,
        };
        return transferKit(api, body, lead.id, action === "failTransfer");
      }
      case "cancelLamp":
      case "cancelLead": {
        const item = action === "cancelLead" ? lead : lamp;
        return cancel(api, order, before.claim(item.id, order));
      }
      case "lead":
      case "lamp":
      case "kit": {
        const item = action === "lead" ? lead : lamp;
        const form = await reserveForm(app, order.attendee_id, item.sku);
        return reserve(app, form, quantity, action === "kit");
      }
    }
  })(commands);
};
