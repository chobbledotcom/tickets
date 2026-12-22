import { assertEquals, assertRejects } from "@std/assert";
import { it } from "@std/testing/bdd";
import type * as v from "valibot";
import { sql } from "#db/sql.ts";
import { byId, requiredMapValue } from "#fp";
import { firstOf } from "#shared/required-value.ts";
import { reservationApi } from "#shared/stock/reservation-wire.ts";
import {
  conflict,
  holdRef,
  path,
  reviewPath,
  saved,
} from "#test/blackbox/admin-api/stock-reservations.ts";
import { type Api, expectJson } from "#test/blackbox/api.ts";
import { placeHold } from "#test/blackbox/stock/holds.ts";
import { addBulkItem, attach, stockRoom } from "#test/blackbox/stock/items.ts";
import { reserveForm } from "#test/blackbox/stock/reservations.ts";
import {
  type Booking,
  cancel,
  expectedClaim,
  prepareBookings,
  reserve,
} from "#test/shared/db/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withDbFault } from "#test-utils/db-fault.ts";
import {
  expectStockChanges,
  observedSteps,
} from "#test-utils/observed-steps.ts";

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

const observeKitReservations = async (commands: readonly KitRequest[]) => {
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
  const { orders, stored } = await prepareBookings(room, lamp.id);
  const read = async () => {
    const { claim, history, holds, items, rows, stock } = await stored();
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

const initial = {
  available: true,
  holds: [],
  lampStock: 3,
  lamps: [],
  lampVersion: 1,
  leadStock: 4,
  leads: [],
  leadVersion: 1,
  rows: 0,
};
const oneLead = { leads: [expectedClaim(2, 1, 1)], leadVersion: 2, rows: 1 };

describeWithEnv("Kit reservation storage", { db: true }, () => {
  it("requires two leads per lamp for a kit but no leads for lamps alone", async () => {
    const lamps = [expectedClaim(1, 2, 1)];
    await expectStockChanges(observeKitReservations, initial, [
      [["lead", 2, 1], "written", oneLead],
      [["kit", 1, 2], "refused"],
      [["lamp", 1, 2], "written", { lamps, lampVersion: 2, rows: 2 }],
    ]);
  });

  it("keeps complete batches on refusal and transfers the hold to the right lamp reservation exactly once", async () => {
    const releasedLead = expectedClaim(2, 1, 1, true);
    const kitLamps = expectedClaim(1, 2, 1);
    const otherLamp = expectedClaim(2, 1, 2);
    const lamps = [expectedClaim(1, 2, 1, true), otherLamp];
    const leads = [releasedLead, expectedClaim(1, 4, 3, true)];
    const open = {
      heldFor: "Stage",
      lamp: true,
      outcome: "open" as const,
      quantity: 2,
      revision: 1,
      transferredTo: null,
    };
    const transferred = {
      ...open,
      outcome: "transferred" as const,
      revision: 2,
      transferredTo: 4,
    };
    const returnedLamps = [...lamps, expectedClaim(1, 2, 4, true)];
    const returnedLeads = [...leads, expectedClaim(1, 4, 5, true)];
    await expectStockChanges(observeKitReservations, initial, [
      [["lead", 2, 1], "written", oneLead],
      [["kit", 1, 2], "refused"],
      [["cancelLead", 2], "written", { leads: [releasedLead], leadVersion: 3 }],
      [
        ["kit", 1, 2],
        "written",
        {
          lamps: [kitLamps],
          lampVersion: 2,
          leads: [releasedLead, expectedClaim(1, 4, 3)],
          leadVersion: 4,
          rows: 3,
        },
      ],
      [["kit", 2, 1], "refused"],
      [["lamp", 2, 2], "refused"],
      [
        ["lamp", 2, 1],
        "written",
        { lamps: [kitLamps, otherLamp], lampVersion: 3, rows: 4 },
      ],
      [["cancelLamp", 1], "written", { lamps, lampVersion: 4 }],
      [["hold", 2], "written", { holds: [open] }],
      [["transfer", 1, 2], "refused"],
      [["cancelLead", 1], "written", { leads, leadVersion: 5 }],
      [["transfer", 1, 1], "refused"],
      [["failTransfer", 1, 2], "aborted"],
      [
        ["transfer", 1, 2],
        "written",
        {
          holds: [transferred],
          lamps: [...lamps, expectedClaim(1, 2, 4)],
          lampVersion: 5,
          leads: [...leads, expectedClaim(1, 4, 5)],
          leadVersion: 6,
          rows: 6,
        },
      ],
      [["transfer", 1, 2], "refused"],
      [["cancelLamp", 1], "written", { lamps: returnedLamps, lampVersion: 6 }],
      [["cancelLead", 1], "written", { leads: returnedLeads, leadVersion: 7 }],
      [["transfer", 1, 2], "refused"],
      [
        ["kit", 1, 2],
        "written",
        {
          lamps: [...returnedLamps, expectedClaim(1, 2, 6)],
          lampVersion: 7,
          leads: [...returnedLeads, expectedClaim(1, 4, 7)],
          leadVersion: 8,
          rows: 8,
        },
      ],
    ]);
  });
});
