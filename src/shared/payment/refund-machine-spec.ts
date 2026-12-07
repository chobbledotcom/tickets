// effects: pure
/** Executable state-machine declaration for provider refund authority.
 * Missing cells in EXPECTED_MOVES are declared refusals verified by tests. */

import type { Money } from "#payment/money.ts";
import {
  armRefundSend,
  markRefundCompleted,
  markRefundLocalRecorded,
  markRefundObservationDue,
  readyRefund,
  rearmKeyedRefund,
  returnRefundToReady,
} from "#payment/refund-authority.ts";
import {
  markRefundOwnerChoiceNeeded,
  markRefundProviderConflict,
  mayReplaceRefundWithFreshEvidence,
  type RefundOwnerChoice,
  type RefundOwnerChoiceName,
  resolveRefundOwnerChoice,
} from "#payment/refund-authority-choice.ts";
import type {
  RefundAuthorityState,
  RefundRequestGeneration,
} from "#payment/refund-authority-state.ts";
import type { RefundConflictDecision } from "#payment/refund-conflict-decision.ts";
import { refundReplayUntil } from "#payment/refund-replay-window.ts";
import {
  derivedNodeIds,
  type ExpectedMove,
  type MachineEvent,
  type MachineMoves,
  type MachineMovesReader,
  type MachineNode,
  type MachineRepresentative,
  machineRep,
  movesIn,
} from "#shared/schema-atlas/machine-spec.ts";

const NOW = 1_750_000_000_000;
const NEXT = NOW + 60_000;
const REQUEST_INDEX = "spec-refund-request";

/** One keyed request generation. `replayUntil` sets its replay window. */
const keyedRequest = (
  replayUntil: number,
): Extract<RefundRequestGeneration, { capability: "keyed" }> => ({
  capability: "keyed",
  generation: 1,
  identityIndex: REQUEST_INDEX,
  replayUntil,
});
/** A keyed request whose replay window closes exactly at the send time. */
const KEYED = keyedRequest(NOW);
const KEYLESS: RefundRequestGeneration = {
  capability: "keyless",
  generation: 1,
  identityIndex: REQUEST_INDEX,
};
/** A keyed request whose safe replay window has already closed. */
const EXPIRED_KEYED = keyedRequest(NOW - 1);

/** Provider evidence shapes the conflict transitions accept: exact valid
 * money fixtures, never parsed. */
const CAPTURED_MONEY: Money = { amount: 2_500, currency: "GBP" };
const PART_MONEY: Money = { amount: 500, currency: "GBP" };
const NOTHING_MONEY: Money = { amount: 0, currency: "GBP" };
const conflictEvidence = (
  kind: RefundConflictDecision["kind"],
  refunded: Money,
): RefundConflictDecision => ({ captured: CAPTURED_MONEY, kind, refunded });
const RETURNED_EVIDENCE = conflictEvidence("returned", PART_MONEY);
const NOT_SENT_EVIDENCE = conflictEvidence("not_sent", NOTHING_MONEY);
const WAIT_EVIDENCE = conflictEvidence("wait", PART_MONEY);

/** The nodes of the map. `completed` splits by whether Money holds the
 * record yet, and an owner choice splits by the evidence it carries. Those
 * differences change which moves are open. */
export type RefundNodeId =
  | "check"
  | "choice_not_sent"
  | "choice_open"
  | "choice_returned"
  | "observing"
  | "ready"
  | "recorded"
  | "returned"
  | "send_armed";

/** The map node one stored state belongs to. Total: every valid state has
 * exactly one home. */
export const refundNodeOf = (state: RefundAuthorityState): RefundNodeId => {
  switch (state.kind) {
    case "ready":
      return "ready";
    case "send_armed":
      return "send_armed";
    case "observing":
      return "observing";
    case "needs_provider_check":
      return "check";
    case "completed":
      return state.local.kind === "recorded" ? "recorded" : "returned";
    case "needs_owner_choice":
      return state.decision.kind === "returned_or_not_sent"
        ? "choice_open"
        : state.decision.kind === "returned"
          ? "choice_returned"
          : "choice_not_sent";
  }
};

/** One stored state standing for a whole family the machine must treat the
 * same way — keyed, keyless, or keyed past its replay window. */
export type RefundRepresentative = MachineRepresentative<RefundAuthorityState>;

const readyKeyed = readyRefund({
  evidenceRevision: 1,
  nextActionAt: NEXT,
  now: NOW,
  request: KEYED,
});
const readyKeyless = readyRefund({
  evidenceRevision: 1,
  nextActionAt: NEXT,
  now: NOW,
  request: KEYLESS,
});
const armedPastWindow = armRefundSend(
  readyRefund({
    evidenceRevision: 1,
    nextActionAt: NEXT,
    now: NOW - 7_200_000,
    request: EXPIRED_KEYED,
  }),
  NOW - 3_600_000,
  NEXT,
);
const armedKeyed = armRefundSend(readyKeyed, NOW, NEXT);
const armedKeyless = armRefundSend(readyKeyless, NOW, NEXT);
const armedStates = [
  machineRep("keyed", armedKeyed),
  machineRep("keyless", armedKeyless),
  machineRep("keyed_expired", armedPastWindow),
];

/** The three capability families, built through the same transition. */
const family = (
  run: (state: RefundAuthorityState) => RefundAuthorityState,
): readonly RefundRepresentative[] =>
  armedStates.map(({ state, tag }) => machineRep(tag, run(state)));
const providerConflictRun =
  (evidence: RefundConflictDecision) => (state: RefundAuthorityState) =>
    markRefundProviderConflict(state, NOW, evidence);
const providerConflictReps = (evidence: RefundConflictDecision) =>
  family(providerConflictRun(evidence));
const ownerChoiceNeededRun =
  (reason: Parameters<typeof markRefundOwnerChoiceNeeded>[2]) =>
  (state: RefundAuthorityState) =>
    markRefundOwnerChoiceNeeded(state, NOW, reason);

export type RefundNode = MachineNode<RefundAuthorityState, RefundNodeId>;

/** Every node with the real states behind it — all built by the production
 * constructors, several through multi-step paths. A representative can
 * therefore never hold a shape the code cannot reach. */
export const REFUND_NODES: readonly RefundNode[] = [
  {
    id: "ready",
    reps: [
      machineRep("keyed", readyKeyed),
      machineRep("keyless", readyKeyless),
      // Proof of not-sent can hand back a keyed request whose window has
      // already closed. The machine must still answer for that shape.
      machineRep(
        "keyed_expired",
        returnRefundToReady(armedPastWindow, 2, NOW, NEXT),
      ),
    ],
  },
  { id: "send_armed", reps: armedStates },
  {
    id: "observing",
    reps: family((state) => markRefundObservationDue(state, NOW, NEXT)),
  },
  {
    // The one node with no owner or system exit: only fresh provider
    // evidence can settle an inconclusive conflict, so it can wait.
    awaits: "provider",
    id: "check",
    reps: providerConflictReps(WAIT_EVIDENCE),
  },
  {
    id: "choice_open",
    /* jscpd:ignore-start -- declarative machine state representatives */
    reps: [
      machineRep(
        "keyless_possibly_sent",
        markRefundOwnerChoiceNeeded(armedKeyless, NOW, "possibly_sent"),
      ),
      machineRep(
        "keyed_rejected",
        markRefundOwnerChoiceNeeded(armedKeyed, NOW, "provider_rejected"),
      ),
      machineRep(
        "keyed_unreadable",
        markRefundOwnerChoiceNeeded(readyKeyed, NOW, "provider_unreadable"),
      ),
      machineRep(
        "keyed_window_expired",
        markRefundOwnerChoiceNeeded(
          armedPastWindow,
          NOW,
          "replay_window_expired",
        ),
      ),
    ],
    /* jscpd:ignore-end */
  },
  {
    id: "choice_not_sent",
    reps: providerConflictReps(NOT_SENT_EVIDENCE),
  },
  {
    id: "choice_returned",
    reps: providerConflictReps(RETURNED_EVIDENCE),
  },
  {
    id: "returned",
    reps: family((state) => markRefundCompleted(state, NOW, "provider")),
  },
  {
    id: "recorded",
    reps: family((state) =>
      markRefundLocalRecorded(markRefundCompleted(state, NOW, "provider"), NOW),
    ),
  },
];

/** Fresh evidence only reaches states the engine can replace — a settled
 * conflict decision is the owner's alone. */
const whenEvidenceMayReplace =
  (run: (state: RefundAuthorityState) => RefundAuthorityState) =>
  (state: RefundAuthorityState): RefundAuthorityState => {
    if (!mayReplaceRefundWithFreshEvidence(state)) {
      throw new Error("Fresh evidence cannot replace this state");
    }
    return run(state);
  };

/** The owner answers only a state that is asking. */
const whenOwnerChoice =
  (
    run: (
      state: Extract<RefundAuthorityState, { kind: "needs_owner_choice" }>,
    ) => RefundAuthorityState,
  ) =>
  (state: RefundAuthorityState): RefundAuthorityState => {
    if (state.kind !== "needs_owner_choice") {
      throw new Error("Only an owner choice can be answered");
    }
    return run(state);
  };

/** The not-sent owner choice, built the way the resolution route builds it:
 * the NEW generation gets a fresh replay window from the decision time.
 * Never the old request's window, which can already be closed. */
const notSentChoice = (
  state: Extract<RefundAuthorityState, { kind: "needs_owner_choice" }>,
): RefundOwnerChoice => {
  const common = {
    decidedAt: NEXT,
    evidenceRevision: state.evidenceRevision + 1,
    kind: "provider_confirmed_not_sent" as const,
    nextActionAt: NEXT,
    requestIndex: state.request.identityIndex,
  };
  return state.request.capability === "keyed"
    ? {
        ...common,
        capability: "keyed",
        replayUntil: refundReplayUntil("stripe", NEXT),
      }
    : { ...common, capability: "keyless" };
};

export type RefundEventId =
  | "arm"
  | "conflict_not_sent"
  | "conflict_returned"
  | "conflict_wait"
  | "expired"
  | "observe"
  | "owner_confirms_not_sent"
  | "owner_confirms_returned"
  | "possibly_sent"
  | "proved_not_sent"
  | "provider_returned"
  | "record_in_money"
  | "rejected"
  | "replay"
  | "unreadable";

export type RefundMachineEvent = MachineEvent<
  RefundAuthorityState,
  RefundEventId
>;

const refundEvent = (
  id: RefundEventId,
  actor: RefundMachineEvent["actor"],
  run: RefundMachineEvent["run"],
  movesMoney = false,
): RefundMachineEvent => ({
  actor,
  id,
  labelKey: `schema.refund.edge.${id}`,
  movesMoney,
  run,
});

/** Every way a stored refund can move, each running the real transition. */
export const REFUND_EVENTS: readonly RefundMachineEvent[] = [
  refundEvent(
    "arm",
    "system",
    (state) => armRefundSend(state, NOW, NEXT),
    true,
  ),
  refundEvent("observe", "provider", (state) =>
    markRefundObservationDue(state, NOW, NEXT),
  ),
  refundEvent(
    "replay",
    "system",
    (state) => rearmKeyedRefund(state, REQUEST_INDEX, NOW, NEXT),
    true,
  ),
  refundEvent("proved_not_sent", "provider", (state) =>
    returnRefundToReady(state, state.evidenceRevision + 1, NOW, NEXT),
  ),
  refundEvent(
    "provider_returned",
    "provider",
    whenEvidenceMayReplace((state) =>
      markRefundCompleted(state, NOW, "provider"),
    ),
  ),
  /* jscpd:ignore-start -- declarative machine transition table */
  refundEvent(
    "unreadable",
    "provider",
    ownerChoiceNeededRun("provider_unreadable"),
  ),
  refundEvent(
    "rejected",
    "provider",
    ownerChoiceNeededRun("provider_rejected"),
  ),
  refundEvent(
    "expired",
    "system",
    ownerChoiceNeededRun("replay_window_expired"),
  ),
  refundEvent("possibly_sent", "system", ownerChoiceNeededRun("possibly_sent")),
  /* jscpd:ignore-end */
  refundEvent(
    "conflict_returned",
    "provider",
    providerConflictRun(RETURNED_EVIDENCE),
  ),
  refundEvent(
    "conflict_not_sent",
    "provider",
    providerConflictRun(NOT_SENT_EVIDENCE),
  ),
  refundEvent("conflict_wait", "provider", providerConflictRun(WAIT_EVIDENCE)),
  refundEvent(
    "owner_confirms_returned",
    "owner",
    whenOwnerChoice((state) =>
      resolveRefundOwnerChoice(state, {
        decidedAt: NEXT,
        kind: "provider_confirmed_returned",
      }),
    ),
  ),
  refundEvent(
    "owner_confirms_not_sent",
    "owner",
    whenOwnerChoice((state) =>
      resolveRefundOwnerChoice(state, notSentChoice(state)),
    ),
  ),
  refundEvent("record_in_money", "owner", (state) =>
    markRefundLocalRecorded(state, NOW),
  ),
];
/** send_armed and observing are one family to every transition — the code
 * itself guards them together (requireActiveSentRefund) — so they share one
 * declared row. */
const ACTIVE_SENT_MOVES: Readonly<
  Partial<Record<RefundEventId, ExpectedMove<RefundNodeId>>>
> = {
  conflict_not_sent: "choice_not_sent",
  conflict_returned: "choice_returned",
  conflict_wait: "check",
  expired: { perRep: { keyed_expired: "choice_open" } },
  observe: "observing",
  possibly_sent: { perRep: { keyless: "choice_open" } },
  proved_not_sent: "ready",
  provider_returned: "returned",
  rejected: "choice_open",
  replay: { perRep: { keyed: "send_armed" } },
};

/** The declared machine: for each node, the events that must move it and
 * where to. EVERY other (event × representative) pair is thereby declared a
 * refusal, and the mirror test executes all of them — nothing is skipped.
 *
 * Two recorded wrinkles, kept as-is rather than smoothed over:
 * - `ready × arm` succeeds even for a keyed request past its replay window
 *   (`armRefundSend` does not re-check the window. The engine's send
 *   admission is the gate that does).
 * - `send_armed/observing × expired` fires only for the representative whose
 *   window has actually closed — the split IS the replay-window rule. */
export const EXPECTED_MOVES: MachineMoves<RefundNodeId, RefundEventId> = {
  check: {
    conflict_not_sent: "choice_not_sent",
    conflict_returned: "choice_returned",
    conflict_wait: "check",
    provider_returned: "returned",
  },
  choice_not_sent: {
    owner_confirms_not_sent: "ready",
  },
  choice_open: {
    conflict_not_sent: "choice_not_sent",
    conflict_returned: "choice_returned",
    conflict_wait: "check",
    owner_confirms_not_sent: "ready",
    owner_confirms_returned: "returned",
    provider_returned: "returned",
  },
  choice_returned: {
    owner_confirms_returned: "returned",
  },
  observing: ACTIVE_SENT_MOVES,
  ready: {
    arm: "send_armed",
    conflict_not_sent: "choice_not_sent",
    conflict_returned: "choice_returned",
    conflict_wait: "check",
    provider_returned: "returned",
    unreadable: "choice_open",
  },
  recorded: {},
  returned: {
    record_in_money: "recorded",
  },
  send_armed: ACTIVE_SENT_MOVES,
};

/** The table's readers: the declared destination of one cell, or the one
 * plain answer a whole row of shapes shares. */
export const REFUND_MOVES: MachineMovesReader<RefundNodeId, RefundEventId> =
  movesIn(EXPECTED_MOVES);

/** The map event each owner choice fires. */
const OWNER_EVENT_FOR = {
  provider_confirmed_not_sent: "owner_confirms_not_sent",
  provider_confirmed_returned: "owner_confirms_returned",
} as const satisfies Record<RefundOwnerChoiceName, RefundEventId>;

/** The node an owner choice puts the record on, read from the open
 * decision's row of the table. The open decision offers both answers to
 * every shape, so the cell must be a plain one. A split there is a bug
 * the resolver refuses loudly. */
export const refundChoiceTarget = (
  choice: RefundOwnerChoiceName,
): RefundNodeId => REFUND_MOVES.plain("choice_open", OWNER_EVENT_FOR[choice]);

const MONEY_SENDING_NODES: ReadonlySet<RefundNodeId> = new Set(
  derivedNodeIds({
    events: REFUND_EVENTS,
    moves: EXPECTED_MOVES,
    nodes: REFUND_NODES,
  }).movedBy((event) => event.movesMoney),
);

/** Whether the machine declares any money-sending move out of this node.
 * An owner action that runs the engine in "send" mode from such a node can
 * move real money. Pure evidence checks ("observe only") never can. */
export const refundNodeSendsMoney = (node: RefundNodeId): boolean =>
  MONEY_SENDING_NODES.has(node);
