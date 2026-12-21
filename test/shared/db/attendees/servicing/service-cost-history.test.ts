import { assertEquals } from "@std/assert";
import { describe, it } from "@std/testing/bdd";
import {
  matchesStoredCostReplay,
  planServiceCost,
  planServiceCostAdjustment,
  type RecordServiceCostInput,
  type ServiceCostPlan,
  serviceCostBalance,
  serviceCostReplayReceipt,
} from "#db/attendees/service-cost-rules.ts";
import type { AccountRef } from "#shared/ledger/types.ts";

/* jscpd:ignore-start -- static data, not code */
const costs = [
  {
    account: { id: "3", type: "cost" },
    costId: 7,
    listingId: 3,
    occurredAt: "2026-08-01T00:00:00Z",
  },
  {
    account: { id: "9", type: "business_cost" },
    costId: 17,
    listingId: null,
    occurredAt: "2026-12-31T23:59:59Z",
  },
];
const world = { id: "world", type: "external" };
/* jscpd:ignore-end */

type Entry = { amount: number; id: number };

const assertFormGuards = (
  current: Parameters<typeof planServiceCostAdjustment>[0],
  group: readonly Entry[],
) => {
  const { amount, revision } = current;
  const edit = (to: number, seen: number | null) =>
    planServiceCostAdjustment(current, to, seen);
  assertEquals(edit(amount, revision), { kind: "saved" });
  const refusal =
    amount === 0
      ? { kind: "reversed" as const }
      : { amount, kind: "stale" as const };
  const old = group.slice(1).map((entry) => entry.id);
  for (const seen of [null, revision + 1, ...old]) {
    assertEquals(edit(amount, seen), { kind: "saved" });
    assertEquals(edit(amount === 25 ? 40 : 25, seen), refusal);
    if (amount !== 0) assertEquals(edit(0, seen), refusal);
  }
};

/** Only the test assigns transfer ids. The planner supplies both accounts and the amount. */
const entryFor = (
  { leg }: ServiceCostPlan,
  account: AccountRef,
  delta: number,
  id: number,
): Entry => {
  assertEquals(leg, {
    amount: Math.abs(delta),
    destination: delta > 0 ? world : account,
    source: delta > 0 ? account : world,
  });
  return {
    amount: leg.source.type === "external" ? -leg.amount : leg.amount,
    id,
  };
};

const checkReplay = (
  input: RecordServiceCostInput,
  transferId: number,
  group: readonly Entry[],
  amount: number,
) => {
  const stored = { ...input, transferId };
  for (const occurredAt of [input.occurredAt, "2027-01-01T00:00:00Z"]) {
    const request = { ...input, occurredAt };
    assertEquals(matchesStoredCostReplay(stored, request), true);
    const receipt = serviceCostReplayReceipt(stored, (id) => {
      assertEquals(id, transferId);
      return serviceCostBalance(group);
    });
    assertEquals(receipt, {
      amount,
      id: transferId,
      kind: "replayed",
      occurredAt: input.occurredAt,
    });
  }
  for (const patch of [
    { amount: 40 },
    { listingId: 4 },
    { memo: "Repair" },
    { servicingId: 10 },
  ]) {
    assertEquals(
      matchesStoredCostReplay(stored, { ...input, ...patch }),
      false,
    );
  }
  const deleted = {
    amount: input.amount,
    listingId: null,
    memo: null,
    occurredAt: null,
    servicingId: null,
    transferId,
  };
  assertEquals(matchesStoredCostReplay(deleted, input), false);
};

for (const { account, costId, listingId, occurredAt } of costs) {
  const input = {
    amount: 25,
    listingId,
    memo: "Travel",
    occurredAt,
    reference: `form-${costId}`,
    servicingId: 9,
  };

  const assertHistory = (targets: readonly number[]) => {
    const original = planServiceCost(input);
    assertEquals(original.occurredAt, occurredAt);
    assertEquals(original.memo, input.memo);
    assertEquals(original.parts, ["service_cost_request", input.reference]);
    const first = entryFor(original, account, input.amount, costId);
    const start = { amount: input.amount, group: [first], revision: costId };
    targets.reduce(({ amount, group, revision }, target) => {
      const balance = serviceCostBalance(group);
      assertEquals(balance, { amount, revision });
      checkReplay(input, costId, group, amount);
      const current = { ...balance, account, costId, occurredAt };
      assertFormGuards(current, group);
      const plan = planServiceCostAdjustment(current, target, revision);
      if (amount === 0) {
        assertEquals(plan, { kind: "reversed" });
        return { amount, group, revision };
      }
      if (plan.kind !== "post")
        throw new Error(`Expected a correction, got ${plan.kind}`);
      assertEquals(plan.occurredAt, occurredAt);
      assertEquals(plan.memo, `\x00svc_adj:${costId}`);
      assertEquals(plan.parts, [
        "service_cost_revision",
        costId,
        revision,
        target,
      ]);
      // Transfers for other costs can take the intervening ids.
      const next = revision + (listingId === null ? 3 : 1);
      const entry = entryFor(plan, account, target - amount, next);
      return { amount: target, group: [entry, ...group], revision: entry.id };
    }, start);
  };

  describe(`Service costs on ${account.type}`, () => {
    it("rejects old forms after the amount returns and keeps a reversal final", () => {
      assertHistory([0, 25]);
      assertHistory([40, 0, 25]);
      assertHistory([40, 25, 0, 25]);
      assertHistory([40, 25, 40, 0, 25]);
    });

    it("keeps the exact cost at one unit and at the largest whole amount", () => {
      assertHistory([1, Number.MAX_SAFE_INTEGER, 0, 25]);
      assertHistory([Number.MAX_SAFE_INTEGER, 1, 0, 25]);
    });
  });
}
