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
import {
  type FiniteMachine,
  finiteData,
  type Move,
} from "#scripts/verify-models/finite.ts";
import { readModel } from "#scripts/verify-models/language.ts";
import {
  bindTwoWorkers,
  type RefundRules,
  refundWorkers,
} from "#scripts/verify-models/two-workers-language.ts";

const request: ClaimRequest = { attendeeIds: [7], scope: "attendee_set" };
type Worker = (typeof refundWorkers)[number];
// Only the model remembers the stage of each run.
type State = Record<
  Worker,
  RefundRules["domain"]["stages"]["values"][number]
> & {
  // The claim on the payment row identifies its owner. An empty row has none.
  owner: Worker | "none";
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
  const matches = refundWorkers.filter((worker) => {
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

const otherRun = { w1: "w2", w2: "w1" } as const;

const successfulWrite = (
  worker: Worker,
  success: RefundRules["take"]["success"],
  claim: RefundClaim | undefined,
) => ({
  [worker]: success.stage,
  expired: success.lease,
  owner: ownerOf(claim),
});

/** A cutoff at the write time tests the exact boundary in decideClaim. */
const take = (
  rule: RefundRules["take"],
  worker: Worker,
  owner: State["owner"],
  expired: boolean,
  ignoreLease: boolean,
): Move<State> => {
  const before = rows[owner];
  const existing = before.claim;
  const cutoff =
    existing && expired === rule.cutoff.lease && !ignoreLease
      ? existing.writtenAt
      : later;
  const decision = decideClaim(existing, request, cutoff);
  const when = { [worker]: rule.guard.stage, expired, owner };
  if (!holdsTheRow(decision)) return { when, write: {} };
  const stored = grantClaim(before, claims[worker]);
  return {
    when,
    write: {
      ...(owner !== "none" && expired === rule.replace.lease
        ? { [owner]: rule.replace.stage }
        : {}),
      ...successfulWrite(worker, rule.success, stored.claim),
    },
  };
};

/** A displaced run keeps its own fence. The control borrows a replacement's
 * fence only if one exists. A refusal leaves every field intact. */
const settle = (
  rule: RefundRules["settle"],
  worker: Worker,
  owner: State["owner"],
  borrowFence: boolean,
): Move<State> => {
  const borrow = borrowFence || rule.request.claim === "borrow";
  const held = claims[borrow && owner !== "none" ? owner : worker];
  const result = settledRowState(
    rows[owner],
    { phase: held.phase },
    {
      commandId: held.commandId,
      heldSince: held.writtenAt,
    },
    later,
  );
  const when = {
    [worker]: worker === owner ? rule.guard.held : rule.guard.other,
    owner,
  };
  if (result === null) return { when, write: {} };
  return {
    when,
    write: {
      ...successfulWrite(worker, rule.success, result.claim),
      ...(worker !== owner ? { staleRelease: rule.stale.mark } : {}),
    },
  };
};

/** Apalache can choose any enabled action or pause. It checks the start and
 * each step from any safe state. It does not guarantee that a run finishes. */
export const refundMachine = (
  fault: "none" | "borrow fence" | "early expiry",
  text = readModel("TwoWorkers"),
): FiniteMachine<State> => {
  const rules = bindTwoWorkers(text);
  const { domain, safety, start } = rules;
  const { clock } = rules.expire;
  const { change } = rules.restart;
  const { values: stages } = domain.stages;
  const { values: owners } = domain.owners;
  return {
    actions: {
      Expire: clock.owners.map((owner) => ({
        when: { expired: clock.before, owner },
        write: { expired: clock.after },
      })),
      Restart: refundWorkers.map((worker) => ({
        when: { [worker]: change.before },
        write: { [worker]: change.after },
      })),
      Settle: refundWorkers.flatMap((worker) =>
        owners.map((owner) =>
          settle(rules.settle, worker, owner, fault === "borrow fence"),
        ),
      ),
      Take: refundWorkers.flatMap((worker) => [
        take(rules.take, worker, "none", rules.take.empty.lease, false),
        ...rules.take.other.leases.map((expired) =>
          take(
            rules.take,
            worker,
            otherRun[worker],
            expired,
            fault === "early expiry" && !expired,
          ),
        ),
      ]),
    },
    domains: {
      expired: domain.leases.values,
      owner: owners,
      staleRelease: domain.marks.values,
      w1: stages,
      w2: stages,
    },
    // Two legitimate completions also leave an empty row. The row alone
    // cannot expose a stale release.
    forbidden: [
      { staleRelease: safety.stale.mark },
      { expired: safety.empty.lease, owner: safety.empty.owner },
      ...refundWorkers.flatMap((worker): Partial<State>[] => [
        { [worker]: safety.other.stage, owner: "none" },
        { [worker]: safety.other.stage, owner: otherRun[worker] },
        ...stages
          .filter((stage) => stage !== safety.held.stage)
          .map((stage) => ({ [worker]: stage, owner: worker })),
      ]),
    ],
    initial: {
      expired: start.age.lease,
      owner: start.row.owner,
      staleRelease: start.stale.mark,
      w1: start.first.stage,
      w2: start.second.stage,
    },
  };
};

const workerData = (fault: Parameters<typeof refundMachine>[0]) => async () =>
  finiteData("TwoWorkers", refundMachine(fault));

export const twoWorkersModelData = workerData("none");
export const corruptSettleData = workerData("borrow fence");
export const earlyExpiryData = workerData("early expiry");
