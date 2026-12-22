import { it } from "@std/testing/bdd";
import { expectStockChanges } from "#test/shared/db/stock/changes.ts";
import {
  expectedClaim,
  observeAllocations,
} from "#test/shared/db/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";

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
