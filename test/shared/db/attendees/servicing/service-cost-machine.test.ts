import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { serviceCostDecision } from "#db/attendees/service-cost-machine-spec.ts";
import { planServiceCostAdjustment } from "#db/attendees/service-cost-rules.ts";

/** Each pair gives the answer to a fresh form and to an old form. */
const edits = [
  [25, 25, "saved", "saved"],
  [25, 40, "post", "stale"],
  [25, 0, "post", "stale"],
  [40, 25, "post", "stale"],
  [40, 40, "saved", "saved"],
  [40, 0, "post", "stale"],
  [0, 25, "reversed", "reversed"],
  [0, 40, "reversed", "reversed"],
  [0, 0, "saved", "saved"],
] as const;

const expectAdjustment = (
  amount: number,
  target: number,
  revision: number,
  expected: ReturnType<typeof serviceCostDecision>,
) => {
  const account = { id: "3", type: "cost" };
  const current = {
    account,
    amount,
    costId: 7,
    occurredAt: "2026-08-01T00:00:00Z",
    revision: 9,
  };
  expect(serviceCostDecision(amount, target, revision === 9)).toBe(expected);
  const plan = planServiceCostAdjustment(current, target, revision);
  if (expected !== "post") {
    expect(plan).toEqual(
      expected === "stale" ? { amount, kind: expected } : { kind: expected },
    );
    return;
  }
  const world = { id: "world", type: "external" };
  expect(plan).toMatchObject({
    kind: "post",
    leg: {
      amount: Math.abs(target - amount),
      destination: target > amount ? world : account,
      source: target > amount ? account : world,
    },
  });
};

describe("Service event cost adjustments", () => {
  for (const [amount, target, fresh, old] of edits) {
    it(`${amount} to ${target} honours the revision and keeps reversals final`, () => {
      expectAdjustment(amount, target, 9, fresh);
      expectAdjustment(amount, target, 7, old);
    });
  }
});
