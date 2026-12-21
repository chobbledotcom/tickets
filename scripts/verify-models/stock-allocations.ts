import { assertIsError } from "@std/assert";
import { execute } from "#db/client.ts";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { stockItemWrites, transitionStockItem } from "#db/stock/items.ts";
import {
  changeReservation,
  reservationKey,
} from "#db/stock/reservation-command.ts";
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
import { seedBooking } from "#scripts/verify-models/subscriptions/environment.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { requireSuccess, tryResultAsync } from "#shared/result.ts";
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

/** The key covers every required part even for a request for the item alone. */
const reserve = (
  bookingId: number,
  item: { id: number; revision: number },
  needed: boolean,
  quantity = 1,
  parts: Parameters<typeof reservationKey>[1] = [],
  kit = false,
) => {
  const day = parseDateStringOrThrow("2027-01-01", "model day");
  const reserveKey = reservationKey(
    {
      attendeeId: bookingId,
      bookingId,
      date: "",
      endAt: null,
      listingId: 1,
      quantity: 1,
      startAt: null,
      window: { day, firstDay: null, lastDay: null },
    },
    [{ id: item.id, quantity: 1, revision: item.revision }, ...parts],
    needed,
  );
  return {
    action: "reserve",
    bookingId,
    quantity,
    reserveKey,
    stockItemId: item.id,
    ...(kit ? { includeKit: "1" as const } : {}),
  } as const;
};

const reservationVerdict = async (
  ...args: Parameters<typeof changeReservation>
) => {
  const result = await changeReservation(...args);
  return typeof result === "string" ? result : "written";
};

const cancel = (bookingId: number, claim: { id: number; revision: number }) =>
  reservationVerdict(bookingId, {
    action: "cancel",
    bookingId,
    reservationId: claim.id,
    revision: claim.revision,
  });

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
  "kit" | "lamp" | "lead" | "cancelLamp" | "cancelLead",
  1 | 2,
  number,
];
const short: KitRequest = ["kit", 1, 2];
const fits: KitRequest = ["kit", 1, 2];
const full: KitRequest = ["kit", 2, 1];
const over: KitRequest = ["lamp", 2, 2];
const releaseLamps: KitRequest = ["cancelLamp", 1, 2];
const requests: readonly KitRequest[] = [
  ["lead", 2, 1],
  short,
  ["cancelLead", 2, 1],
  fits,
  full,
  over,
  ["lamp", 2, 1],
  releaseLamps,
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
  const [items, rows] = await readBatchPrimary([
    from(tables.stock_items).pick("id", "quantity", "revision", "status"),
    reservationRows,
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
    lamp,
    lead,
    state: {
      available: items.every((item) => item.status === "available"),
      cancelled: units(rows.filter((row) => row.status === "cancelled")),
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

const observeKit = stockTrail<KitRequest, "omit" | "ignoreShortage">()(
  async (commands, faultFor) => {
    const { lampId, leadId } = await prepareKit();
    return observedSteps(
      () => kitSnapshot(lampId, leadId),
      async (command: KitRequest, { lamp, lead, claims }) => {
        const [action, booking, requested] = command;
        const isLead = action === "lead" || action === "cancelLead";
        const item = isLead ? lead : lamp;
        const send = () => {
          if (action === "cancelLamp" || action === "cancelLead") {
            const row = requireValue(
              claims(item.id, booking)[0],
              "Missing reservation",
            );
            return cancel(booking, row);
          }
          const parts = isLead
            ? []
            : [{ id: lead.id, quantity: 2, revision: lead.revision }];
          // Both faults submit a real request for the lamp alone.
          const kit = action === "kit" && !faultFor(command);
          return reservationVerdict(
            booking,
            reserve(booking, item, false, requested, parts, kit),
          );
        };
        return { action, booking, outcome: await send(), requested };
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
