import { assertIsError } from "@std/assert";
import { execute } from "#db/client.ts";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { stockItemWrites, transitionStockItem } from "#db/stock/items.ts";
import { BOOKING_STOCK_CONFLICT } from "#db/transaction-error.ts";
import { insertInto, update } from "#db/write.ts";
import { byId, mapFields, requiredMapValue } from "#fp";
import {
  addItem,
  itemForm,
  observedSteps,
  openStockSite,
  withStockDb,
  writeOutcome,
} from "#scripts/verify-models/stock-fixtures.ts";
import { newListing } from "#scripts/verify-models/stock-listing-observed.ts";
import {
  cancel,
  failTransferWrite,
  holdLamps,
  reservationVerdict,
  reserve,
  transferKit,
} from "#scripts/verify-models/stock-reservation-commands.ts";
import { seedBooking } from "#scripts/verify-models/subscriptions/environment.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { requireSuccess, tryResultAsync } from "#shared/result.ts";

type Command =
  | readonly ["reserve" | "cancel" | "otherCustomer", 1 | 2]
  | readonly ["retry" | "checkout" | "zero", 1];

const reservationRows = from(tables.stock_allocations)
  .sortedBy("id")
  .pick(
    "id",
    "itemRevision",
    "listingAttendeeId",
    "quantity",
    "revision",
    "status",
    "stockItemId",
  );

type Claim = Pick<
  DecodedRowOf<"stock_allocations">,
  | "itemRevision"
  | "listingAttendeeId"
  | "quantity"
  | "revision"
  | "status"
  | "stockItemId"
>;

/** Item revision identifies the original claim even after cancellation. */
const history = (rows: readonly Claim[], id: number) =>
  rows
    .filter((row) => row.stockItemId === id)
    .map((row) =>
      mapFields(row, {
        booking: "listingAttendeeId",
        itemRevision: "itemRevision",
        quantity: "quantity",
        revision: "revision",
        status: "status",
      }),
    );

const stored = async () => {
  const [items, bookings, claims] = await readBatchPrimary([
    from(tables.stock_items).pick("id", "status", "quantity", "revision"),
    from(tables.listing_attendees).sortedBy("id").pick("quantity"),
    reservationRows,
  ]);
  const [unit] = firstOf(items, "Missing unit");
  return {
    current: claims.find((row) => row.status === "reserved"),
    state: {
      claims: history(claims, unit.id),
      quantity: unit.quantity,
      revision: unit.revision,
      rows: claims.length,
      status: unit.status,
      tickets: bookings.map((row) => row.quantity),
    },
  };
};

const prepareBookings = async () => {
  await newListing("camp");
  const site = await openStockSite();
  for (const id of [1, 2])
    await seedBooking({ attendeeId: id, id, listingId: 1, quantity: 1 });
  return site.id;
};

const zeroTickets = async () => {
  const change = update(tables.listing_attendees, { quantity: 0 }).where({
    id: 1,
  });
  const result = await tryResultAsync(() => execute(change));
  if (!result.ok) assertIsError(result.error, Error, BOOKING_STOCK_CONFLICT);
  return result.ok ? "written" : "refused";
};

export const observeAllocations = (commands: readonly Command[]) =>
  withStockDb(async () => {
    const unit = await addItem("A", await prepareBookings());
    await execute(
      insertInto(tables.stock_item_listings, {
        listingId: 1,
        quantityRequired: 1,
        stockItemId: unit.id,
      }),
    );
    const original = reserve(1, unit, true);
    return observedSteps(stored, async ([action, booking]: Command, before) => {
      const { revision } = before.state;
      switch (action) {
        case "zero":
          return zeroTickets();
        case "checkout":
          return writeOutcome(
            await transitionStockItem(unit.id, {
              event: "check_out",
              revision,
            }),
          );
        case "retry":
          return reservationVerdict(booking, original);
        case "reserve":
          return reservationVerdict(
            booking,
            reserve(booking, { id: unit.id, revision }, true),
          );
        case "otherCustomer":
        case "cancel": {
          const claim = requireValue(before.current, "No unit to cancel");
          const id =
            action === "otherCustomer" ? claim.listingAttendeeId : booking;
          return cancel(booking, claim, id);
        }
      }
    })(commands);
  });

type KitRequest =
  | readonly [
      "kit" | "lamp" | "lead" | "transfer" | "failTransfer",
      1 | 2,
      number,
    ]
  | readonly ["hold", number]
  | readonly ["cancelLamp" | "cancelLead", 1 | 2];

const prepareKit = async () => {
  const site = await prepareBookings();
  const batch = async (sku: string, quantity: number) =>
    requireSuccess(
      await stockItemWrites.create({
        ...itemForm(sku, site, null),
        quantity,
        trackingMode: "bulk",
      }),
    ).id;
  const lampId = await batch("Lamp", 3);
  const leadId = await batch("Lead", 4);
  await execute(
    insertInto(tables.stock_item_accessories, {
      accessoryItemId: leadId,
      packedInsideParent: 0,
      parentItemId: lampId,
      quantityRequired: 2,
      requiredInKit: 1,
    }),
  );
  return { lampId, leadId };
};

const kitSnapshot = async (lampId: number, leadId: number) => {
  const [items, rows, holds] = await readBatchPrimary([
    from(tables.stock_items).pick("id", "quantity", "revision", "status"),
    reservationRows,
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
  const stock = byId(items);
  const lamp = requiredMapValue(stock, lampId);
  const lead = requiredMapValue(stock, leadId);
  const claims = (id: number, booking: number) =>
    rows.filter(
      (row) =>
        row.status === "reserved" &&
        row.stockItemId === id &&
        row.listingAttendeeId === booking,
    );
  return {
    claims,
    holds,
    lamp,
    lead,
    state: {
      available: items.every((item) => item.status === "available"),
      holds: holds.map((hold) => ({
        heldFor: hold.heldFor,
        lamp: hold.stockItemId === lampId,
        outcome: hold.outcome,
        quantity: hold.quantity,
        revision: hold.revision,
        transferredTo: rows.find(
          (row) => row.id === hold.allocationId && row.stockItemId === lampId,
        )?.itemRevision,
      })),
      lampStock: lamp.quantity,
      lamps: history(rows, lampId),
      lampVersion: lamp.revision,
      leadStock: lead.quantity,
      leads: history(rows, leadId),
      leadVersion: lead.revision,
      rows: rows.length,
    },
  };
};

const sendKit = (
  command: KitRequest,
  { lamp, lead, claims, holds }: Awaited<ReturnType<typeof kitSnapshot>>,
) => {
  if (command[0] === "hold") return holdLamps(lamp, command[1]);
  const [action, booking, requested] = command;
  switch (action) {
    case "failTransfer":
    case "transfer": {
      const [hold] = firstOf(holds, "Missing hold for the lamps");
      const send = () => transferKit(booking, lamp.id, hold, requested);
      return action === "failTransfer" ? failTransferWrite(send) : send();
    }
    case "cancelLamp":
    case "cancelLead": {
      const item = action === "cancelLead" ? lead : lamp;
      const [row] = firstOf(claims(item.id, booking), "Missing reservation");
      return cancel(booking, row);
    }
    case "lead":
      return reservationVerdict(
        booking,
        reserve(booking, lead, false, requested),
      );
    case "kit":
    case "lamp": {
      const parts = [{ id: lead.id, quantity: 2, revision: lead.revision }];
      const kit = action === "kit";
      return reservationVerdict(
        booking,
        reserve(booking, lamp, false, requested, parts, kit),
      );
    }
  }
};

export const observeKitReservations = (commands: readonly KitRequest[]) =>
  withStockDb(async () => {
    const { lampId, leadId } = await prepareKit();
    return observedSteps(() => kitSnapshot(lampId, leadId), sendKit)(commands);
  });
