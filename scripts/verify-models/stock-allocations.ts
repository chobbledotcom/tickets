import { assertIsError } from "@std/assert";
import { execute } from "#db/client.ts";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { stockItemWrites, transitionStockItem } from "#db/stock/items.ts";
import { BOOKING_STOCK_CONFLICT } from "#db/transaction-error.ts";
import { insertInto, update } from "#db/write.ts";
import { byId, requiredMapValue, sumOf } from "#fp";
import {
  addItem,
  itemForm,
  openStockSite,
} from "#scripts/verify-models/stock-fixtures.ts";
import {
  beforeAfterFields,
  linkTrailModel,
  observedSteps,
  stockTrail,
} from "#scripts/verify-models/stock-link-model.ts";
import { newListing } from "#scripts/verify-models/stock-listing-observed.ts";
import {
  cancel,
  holdLamps,
  reservationVerdict,
  reserve,
  transferKit,
} from "#scripts/verify-models/stock-reservation-commands.ts";
import { seedBooking } from "#scripts/verify-models/subscriptions/environment.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { requireSuccess, tryResultAsync } from "#shared/result.ts";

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

const reservationRows = from(tables.stock_allocations).pick(
  "id",
  "listingAttendeeId",
  "quantity",
  "revision",
  "status",
  "stockItemId",
);

const units = sumOf((row: { quantity: number }) => row.quantity);

const stored = async () => {
  const [items, bookings, claims] = await readBatchPrimary([
    from(tables.stock_items).pick("status", "quantity", "revision"),
    from(tables.listing_attendees).where({ id: 1 }).pick("quantity"),
    reservationRows,
  ]);
  const active = claims.filter((row) => row.status === "reserved");
  return {
    current: active[0],
    state: {
      ...firstOf(items, "Missing unit")[0],
      active: units(active),
      cancelled: claims.length - active.length,
      owner: active[0]?.listingAttendeeId ?? 0,
      tickets: firstOf(bookings, "Missing first booking")[0].quantity,
    },
  };
};

const prepareBookings = async () => {
  await newListing("model");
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
  return verdict(result.ok);
};

const verdict = (ok: boolean) => (ok ? "written" : "refused");

const observe = stockTrail<Command, "wrongOwner">()(
  async (commands, faultFor) => {
    const unit = await addItem("A", await prepareBookings());
    await execute(
      insertInto(tables.stock_item_listings, {
        listingId: 1,
        quantityRequired: 1,
        stockItemId: unit.id,
      }),
    );
    const original = reserve(1, unit, true);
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
          return reservationVerdict(booking, original);
        case "reserve":
          return reservationVerdict(
            booking,
            reserve(booking, { id: unit.id, revision }, true),
          );
        case "cancel": {
          const claim = requireValue(before.current, "No unit to cancel");
          const bookingId = faultFor(command)
            ? claim.listingAttendeeId
            : booking;
          return cancel(bookingId, claim);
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

/* jscpd:ignore-start -- static data, not code */
const kitFields = {
  ...beforeAfterFields({
    available: "Bool",
    cancelled: "Int",
    held: "Int",
    lampA: "Int",
    lampB: "Int",
    lampStock: "Int",
    lampVersion: "Int",
    leadA: "Int",
    leadB: "Int",
    leadStock: "Int",
    leadVersion: "Int",
    rows: "Int",
  }),
  action: "Str",
  booking: "Int",
  outcome: "Str",
  requested: "Int",
} as const;
type KitRequest = readonly [
  "kit" | "lamp" | "lead" | "cancelLamp" | "cancelLead" | "hold" | "transfer",
  1 | 2,
  number,
];
const short: KitRequest = ["kit", 1, 2];
const fits: KitRequest = ["kit", 1, 2];
const full: KitRequest = ["kit", 2, 1];
const over: KitRequest = ["lamp", 2, 2];
const releaseLamps: KitRequest = ["cancelLamp", 1, 2];
const blocked: KitRequest = ["transfer", 1, 2];
const moved: KitRequest = ["transfer", 1, 2];
const requests: readonly KitRequest[] = [
  ["lead", 2, 1],
  short,
  ["cancelLead", 2, 1],
  fits,
  full,
  over,
  ["lamp", 2, 1],
  releaseLamps,
  ["hold", 1, 2],
  blocked,
  ["cancelLead", 1, 4],
  moved,
  ["cancelLamp", 1, 2],
  ["cancelLead", 1, 4],
  ["kit", 1, 2],
];
/* jscpd:ignore-end */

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
    from(tables.stock_holds)
      .where({ outcome: "open", stockItemId: lampId })
      .pick("id", "revision", "quantity"),
  ]);
  const stock = byId(items);
  const lamp = requiredMapValue(stock, lampId);
  const lead = requiredMapValue(stock, leadId);
  const active = rows.filter((row) => row.status === "reserved");
  const claims = (id: number, booking: number) =>
    active.filter(
      (row) => row.stockItemId === id && row.listingAttendeeId === booking,
    );
  return {
    claims,
    holds,
    lamp,
    lead,
    state: {
      available: items.every((item) => item.status === "available"),
      cancelled: units(rows.filter((row) => row.status === "cancelled")),
      held: units(holds),
      lampA: units(claims(lampId, 1)),
      lampB: units(claims(lampId, 2)),
      lampStock: lamp.quantity,
      lampVersion: lamp.revision,
      leadA: units(claims(leadId, 1)),
      leadB: units(claims(leadId, 2)),
      leadStock: lead.quantity,
      leadVersion: lead.revision,
      rows: rows.length,
    },
  };
};

const sendKit = (
  [action, booking, requested]: KitRequest,
  { lamp, lead, claims, holds }: Awaited<ReturnType<typeof kitSnapshot>>,
  omitParts: boolean,
) => {
  switch (action) {
    case "hold":
      return holdLamps(lamp, requested);
    case "transfer": {
      const [hold] = firstOf(holds, "Missing hold for the lamps");
      return transferKit(booking, lamp.id, hold, requested);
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
      // Both faults submit a real request for the lamp alone.
      const kit = action === "kit" && !omitParts;
      return reservationVerdict(
        booking,
        reserve(booking, lamp, false, requested, parts, kit),
      );
    }
  }
};

const observeKit = stockTrail<KitRequest, "omit" | "ignoreShortage">()(
  async (commands, faultFor) => {
    const { lampId, leadId } = await prepareKit();
    return observedSteps(
      () => kitSnapshot(lampId, leadId),
      async (command: KitRequest, before) => {
        const [action, booking, requested] = command;
        const outcome = await sendKit(
          command,
          before,
          Boolean(faultFor(command)),
        );
        return { action, booking, outcome, requested };
      },
    )(commands);
  },
);

export const stockKitReservationModel = linkTrailModel({
  factSet: "CommandFacts",
  fields: kitFields,
  initialFault: { beforeLeadB: -1 },
  moduleName: "StockKitReservationsData",
  observe: observeKit,
  patches: {
    debit: [fits, { afterLampStock: 1 }],
    doubleClaim: [moved, { afterHeld: 2 }],
    droppedHold: [blocked, { afterHeld: 0 }],
    lost: [releaseLamps, { afterLampB: 0 }],
    overflow: [
      over,
      { afterLampB: 2, afterLampVersion: 3, afterRows: 4, outcome: "written" },
    ],
    partial: [full, { afterLampB: 1, afterLampVersion: 3, afterRows: 4 }],
    unscaled: [fits, { afterLeadA: 2 }],
  },
  trail: requests,
  victims: { ignoreShortage: short, omit: fits },
});
