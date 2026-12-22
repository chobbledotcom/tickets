import { it } from "@std/testing/bdd";
import { expectStockChanges } from "#test/shared/db/stock/changes.ts";
import {
  expectedClaim,
  observeKitReservations,
} from "#test/shared/db/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";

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
