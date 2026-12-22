/**
 * Two refund runs compete for one payment row, the record of a charge for
 * attendee 7. If w2 takes over while w1 pauses, w1 must not settle the row.
 * This applies even after w2 finishes and the row has no claim.
 *
 * Each slot has a distinct sample command id and write time. A new run in
 * that slot reuses the sample only after its predecessor finishes. The model
 * assumes atomic writes. It tests neither SQL races nor provider payouts.
 */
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
const owners = ["none", ...workers] as const;
// A slot can request the row, hold it, retain a displaced claim or finish.
const stages = ["ready", "active", "replaced", "done"] as const;
type Worker = (typeof workers)[number];
// Only the model remembers the stage of each run.
type State = Record<Worker, (typeof stages)[number]> & {
  // The claim on the payment row identifies its owner. An empty row has none.
  owner: (typeof owners)[number];
  // The cutoff is later than the write time. No lease duration is assumed.
  expired: boolean;
  // Model evidence that a displaced run settled a row it did not own.
  staleRelease: boolean;
};

const claims = {
  w1: checkingClaimFor(request, "refund-run-a", "2026-01-01T00:00:00.000Z"),
  w2: checkingClaimFor(request, "refund-run-b", "2026-01-02T00:00:00.000Z"),
};
const later = "2026-01-03T00:00:00.000Z";

/** Match the returned claim by command, write time and phase (the fence). */
const ownerOf = (claim: RefundClaim | undefined): State["owner"] => {
  if (!claim) return "none";
  const matches = workers.filter((worker) => {
    const expected = claims[worker];
    return (
      claim.commandId === expected.commandId &&
      claim.writtenAt === expected.writtenAt &&
      claim.phase === expected.phase
    );
  });
  assert(matches.length === 1, "The stored claim needs one exact owner.");
  return matches[0]!;
};

const rows = {
  none: EMPTY_ROW_STATE,
  w1: grantClaim(EMPTY_ROW_STATE, claims.w1),
  w2: grantClaim(EMPTY_ROW_STATE, claims.w2),
};

/** A ready run asks decideClaim at the cutoff. Only expiry permits displacement. */
const take = (
  worker: Worker,
  owner: State["owner"],
  expired: boolean,
  ignoreLease: boolean,
): Move<State> => {
  const before = rows[owner];
  const existing = before.claim;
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

/** A displaced run keeps its own fence. The control borrows a replacement's
 * fence only if one exists. A refusal leaves every field intact. */
const settle = (
  worker: Worker,
  owner: State["owner"],
  borrowFence: boolean,
): Move<State> => {
  const held = claims[borrowFence && owner !== "none" ? owner : worker];
  const result = settledRowState(
    rows[owner],
    { phase: held.phase },
    {
      commandId: held.commandId,
      heldSince: held.writtenAt,
    },
    later,
  );
  const when = { [worker]: worker === owner ? "active" : "replaced", owner };
  if (result === null) return { when, write: {} };
  return {
    when,
    write: {
      [worker]: "done",
      expired: false,
      owner: ownerOf(result.claim),
      ...(worker !== owner ? { staleRelease: true } : {}),
    },
  };
};

/** Apalache can choose any enabled action or pause. It checks the start and
 * each step from any safe state. It does not guarantee that a run finishes. */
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
      owners.map((owner) => settle(worker, owner, fault === "borrow fence")),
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
    owner: owners,
    staleRelease: [false, true],
    w1: stages,
    w2: stages,
  },
  // The owner must be the only active run. Two legitimate completions
  // also leave an empty row, so the row alone cannot expose a stale release.
  forbidden: [
    { staleRelease: true },
    { expired: true, owner: "none" },
    ...workers.flatMap((worker): Partial<State>[] => [
      { [worker]: "active", owner: "none" },
      { [worker]: "active", owner: worker === "w1" ? "w2" : "w1" },
      ...stages
        .filter((stage) => stage !== "active")
        .map((stage) => ({ [worker]: stage, owner: worker })),
    ]),
  ],
  // Neither run has taken the row.
  initial: {
    expired: false,
    owner: "none",
    staleRelease: false,
    w1: "ready",
    w2: "ready",
  },
});

const workerData = (fault: Parameters<typeof refundMachine>[0]) =>
  modelDataFor(() => finiteData("TwoWorkers", refundMachine(fault)));

export const twoWorkersModelData = workerData("none");
export const corruptSettleData = workerData("borrow fence");
export const earlyExpiryData = workerData("early expiry");
