// test-groups: run-alone
import { it } from "@std/testing/bdd";
import { observeSupply } from "#scripts/verify-models/stock-supply.ts";
import { MAX_STOCK_QUANTITY } from "#shared/stock/primitives.ts";
import { expectStockChanges } from "#test/scripts/verify-models/stock-command-evidence.ts";

const available = (quantity: number) => ({
  free: quantity,
  live: [],
  quantity,
  revision: 1,
  status: "available" as const,
});

for (const quantity of [1, 2, MAX_STOCK_QUANTITY]) {
  it(`keeps all ${quantity} units on hand until release and through the last day`, async () => {
    const ada = { heldFor: "Ada", quantity, revision: 1 };
    const ben = { ...ada, heldFor: "Ben" };
    const cara = { ...ada, heldFor: "Cara" };
    const full = { free: 0, live: [ada] };
    const free = { free: quantity, live: [] };
    await expectStockChanges(observeSupply(quantity), available(quantity), [
      [["claim", "Ada", quantity, "a"], "written", full],
      [["claim", "Ada", quantity, "a"], "replayed"],
      [["claim", "Ben", quantity, "a"], "idempotency_conflict"],
      [["claim", "Ben", quantity, "b"], "hold_unavailable"],
      [["staleRelease", "Ada"], "stale"],
      [["release", "Ada"], "written", free],
      [["claim", "Ada", quantity, "a"], "replayed"],
      [["claim", "Ben", quantity, "c"], "written", { free: 0, live: [ben] }],
      [["nextDay", "Ben"], "open"],
      [["claim", "Ada", quantity, "d"], "hold_unavailable"],
      [["nextDay", "Ben"], "expired", free],
      [["claim", "Cara", quantity, "e"], "written", { free: 0, live: [cara] }],
    ]);
  });
}

it("keeps the other person's exact quantity when a partial hold ends", async () => {
  const ada = { heldFor: "Ada", quantity: 2, revision: 1 };
  const ben = { heldFor: "Ben", quantity: 1, revision: 1 };
  const shared = { free: 2, live: [ada, ben] };
  await expectStockChanges(observeSupply(5), available(5), [
    [["claim", "Ada", 2, "a"], "written", { free: 3, live: [ada] }],
    [["claim", "Ben", 1, "b"], "written", shared],
    [["claim", "Cara", 3, "c"], "hold_unavailable"],
    [["release", "Ada"], "written", { free: 4, live: [ben] }],
    [["nextDay", "Ben"], "open"],
    [["nextDay", "Ben"], "expired", { free: 5, live: [] }],
  ]);
});

it("refuses the first unit of an empty batch", async () => {
  await expectStockChanges(observeSupply(0), available(0), [
    [["claim", "Ada", 1, "a"], "hold_unavailable"],
  ]);
});
