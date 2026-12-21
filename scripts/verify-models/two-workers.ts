import { assert } from "@std/assert";
import { type ClaimRequest, decideClaim, holdsTheRow } from "#payment/claim.ts";
import { EMPTY_ROW_STATE, type RefundClaim } from "#payment/row-state.ts";
import {
  checkingClaimFor,
  grantClaim,
  settledRowState,
} from "#payment/row-transitions.ts";
import { modelDataFor } from "#scripts/verify-models/data.ts";
import {
  type FiniteMachine,
  finiteData,
  type Move,
} from "#scripts/verify-models/finite.ts";

const request: ClaimRequest = { attendeeIds: [7], scope: "attendee_set" };
const workers = ["w1", "w2"] as const;
const stages = ["ready", "active", "replaced", "done"] as const;
type Worker = (typeof workers)[number];
type State = Record<Worker, (typeof stages)[number]> & {
  owner: Worker | "none";
  expired: boolean;
};

const claims = {
  w1: checkingClaimFor(request, "refund-run-a", "2026-01-01T00:00:00.000Z"),
  w2: checkingClaimFor(request, "refund-run-b", "2026-01-02T00:00:00.000Z"),
};
const later = "2026-01-03T00:00:00.000Z";

/** Each worker keeps its own fence even after a replacement takes the row. */
const ownerOf = (claim: RefundClaim | undefined): State["owner"] => {
  if (!claim) return "none";
  const owners = workers.filter((worker) => {
    const expected = claims[worker];
    return (
      claim.commandId === expected.commandId &&
      claim.writtenAt === expected.writtenAt &&
      claim.phase === expected.phase
    );
  });
  assert(owners.length === 1, "The stored claim needs one exact owner.");
  return owners[0]!;
};

const take = (
  worker: Worker,
  owner: State["owner"],
  expired: boolean,
  ignoreLease: boolean,
): Move<State> => {
  const existing = owner === "none" ? undefined : claims[owner];
  const before = existing
    ? grantClaim(EMPTY_ROW_STATE, existing)
    : EMPTY_ROW_STATE;
  const cutoff =
    existing && !expired && !ignoreLease ? existing.writtenAt : later;
  const decision = decideClaim(existing, request, cutoff);
  const when = { [worker]: "ready", expired, owner };
  if (!holdsTheRow(decision)) return { when, write: {} };
  const stored = grantClaim(before, claims[worker]);
  return {
    when,
    write: {
      ...(owner !== "none" && expired ? { [owner]: "replaced" } : {}),
      [worker]: "active",
      expired: false,
      owner: ownerOf(stored.claim),
    },
  };
};

const settle = (
  worker: Worker,
  owner: Worker,
  borrowFence: boolean,
): Move<State> => {
  const before = grantClaim(EMPTY_ROW_STATE, claims[owner]);
  const held = claims[borrowFence ? owner : worker];
  const result = settledRowState(
    before,
    { phase: held.phase },
    {
      commandId: held.commandId,
      heldSince: held.writtenAt,
    },
    later,
  );
  return {
    when: { [worker]: worker === owner ? "active" : "replaced", owner },
    write:
      result === null
        ? {}
        : { [worker]: "done", expired: false, owner: ownerOf(result.claim) },
  };
};

/** An active worker must own the stored row, and only that worker can be active. */
export const refundMachine = (
  fault: "none" | "borrow fence" | "early expiry",
): FiniteMachine<State> => ({
  actions: {
    Expire: workers.map((owner) => ({
      when: { expired: false, owner },
      write: { expired: true },
    })),
    // Only a completed slot can represent a new invocation. A displaced
    // invocation still has its old fence and can return after another cycle.
    Restart: workers.map((worker) => ({
      when: { [worker]: "done" },
      write: { [worker]: "ready" },
    })),
    Settle: workers.flatMap((worker) =>
      workers.map((owner) => settle(worker, owner, fault === "borrow fence")),
    ),
    Take: workers.flatMap((worker) => {
      const other = worker === "w1" ? "w2" : "w1";
      return [
        take(worker, "none", false, false),
        take(worker, other, false, fault === "early expiry"),
        take(worker, other, true, false),
      ];
    }),
  },
  domains: {
    expired: [false, true],
    owner: ["none", ...workers],
    w1: stages,
    w2: stages,
  },
  forbidden: [
    { expired: true, owner: "none" },
    ...workers.flatMap((worker): Partial<State>[] => [
      { [worker]: "active", owner: "none" },
      { [worker]: "active", owner: worker === "w1" ? "w2" : "w1" },
      ...stages
        .filter((stage) => stage !== "active")
        .map((stage) => ({ [worker]: stage, owner: worker })),
    ]),
  ],
  initial: { expired: false, owner: "none", w1: "ready", w2: "ready" },
});

const workerData = (fault: Parameters<typeof refundMachine>[0]) =>
  modelDataFor(() => finiteData("TwoWorkers", refundMachine(fault)));

export const twoWorkersModelData = workerData("none");
export const corruptSettleData = workerData("borrow fence");
export const earlyExpiryData = workerData("early expiry");
