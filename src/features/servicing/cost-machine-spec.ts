// effects: pure
import type { MachineMoves } from "#shared/schema-atlas/machine-spec.ts";

type CostNode = "active" | "reversed";
type Command = "save" | "reverse" | "retry" | "stale";

/** A fresh form can save the same amount. An old form can only repeat it. */
const moves: MachineMoves<CostNode, Command> = {
  active: { retry: "active", reverse: "reversed", save: "active" },
  reversed: { retry: "reversed", reverse: "reversed" },
};

const nodeOf = (amount: number): CostNode =>
  amount === 0 ? "reversed" : "active";

const commandFor = (
  amount: number,
  target: number,
  fresh: boolean,
): Command => {
  if (fresh) return target === 0 ? "reverse" : "save";
  return target === amount ? "retry" : "stale";
};

/** Missing moves refuse the change. A reversal takes priority over a stale form. */
export const serviceCostDecision = (
  amount: number,
  target: number,
  fresh: boolean,
): "post" | "saved" | "stale" | "reversed" => {
  const from = nodeOf(amount);
  const command = commandFor(amount, target, fresh);
  if (moves[from][command] === undefined) {
    return from === "reversed" ? "reversed" : "stale";
  }
  return amount === target ? "saved" : "post";
};
