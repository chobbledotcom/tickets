// effects: pure
import {
  type MachineEvent,
  type MachineMoves,
  type MachineNode,
  machineRep,
} from "#shared/schema-atlas/machine-spec.ts";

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

type CostEvent = MachineEvent<number, Command> & {
  readonly fresh: boolean;
  readonly target: (amount: number) => number;
};

/** A ledger correction does not send money to a payment provider. */
const event = <Id extends Command>(
  id: Id,
  fresh: boolean,
  target: CostEvent["target"],
): CostEvent & { readonly id: Id } => ({
  actor: "owner",
  fresh,
  id,
  labelKey:
    id === "reverse"
      ? "servicing.action.reverse_cost"
      : "servicing.action.save_amount",
  movesMoney: false,
  run: (amount) => {
    const next = target(amount);
    const decision = serviceCostDecision(amount, next, fresh);
    if (decision === "stale" || decision === "reversed") {
      throw new Error(`The service event cost is ${decision}.`);
    }
    return next;
  },
  target,
});

const correction = (amount: number) => (amount === 25 ? 40 : 25);
const commands: { readonly [Id in Command]: CostEvent & { readonly id: Id } } =
  {
    retry: event("retry", false, (amount) => amount),
    reverse: event("reverse", true, () => 0),
    save: event("save", true, correction),
    stale: event("stale", false, correction),
  };

const nodes: readonly MachineNode<number, CostNode>[] = [
  {
    id: "active",
    reps: [machineRep("original", 25), machineRep("corrected", 40)],
  },
  { id: "reversed", reps: [machineRep("cancelled", 0)] },
];

export const SERVICE_COST_MACHINE = {
  events: Object.values(commands),
  moves,
  nodeOf,
  nodes,
};
