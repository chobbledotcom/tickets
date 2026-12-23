import {
  type Bound,
  phrase,
  section,
  vocabularyFor,
  wording,
} from "#scripts/verify-models/compiler/language.ts";

const stage = {
  active: "active",
  done: "done",
  ready: "ready",
  replaced: "replaced",
} as const;
const run = { "the first run": "w1", "the second run": "w2" } as const;
const owner = { nobody: "none", ...run } as const;
const lease = { current: false, expired: true } as const;
const mark = { off: false, on: true } as const;
const ages = { "current or expired": [lease.current, lease.expired] } as const;

export const refundWorkers = [
  run["the first run"],
  run["the second run"],
] as const;

const runStage = wording({ stage });
const leaseState = wording({ lease });
const staleMark = wording({ mark });
const outcome = {
  refusal: "On refusal, keep every field",
  success: phrase("On success, make the run {stage} and the lease {lease}", {
    lease,
    stage,
  }),
};

const vocabulary = {
  domain: section("Domain", "Two runs and one payment row", {
    leases: phrase("The lease can be {values}", { values: ages }),
    marks: phrase("The stale release mark can be {values}", {
      values: { "off or on": [mark.off, mark.on] },
    }),
    owners: phrase("The owner can be {values}", {
      values: {
        "nobody, the first run or the second run": [
          owner.nobody,
          ...refundWorkers,
        ],
      },
    }),
    stages: phrase("A run can be {values}", {
      values: {
        "ready, active, replaced or done": [
          stage.ready,
          stage.active,
          stage.replaced,
          stage.done,
        ],
      },
    }),
  }),
  expire: section("Action", "Expire", {
    clock: phrase(
      "If {owners} owns the row, change the lease from {before} to {after}",
      {
        after: lease,
        before: lease,
        owners: {
          "either run": refundWorkers,
          "the first run": ["w1"],
          "the second run": ["w2"],
        },
      },
    ),
  }),
  restart: section("Action", "Restart", {
    change: phrase("Change a run from {before} to {after}", {
      after: stage,
      before: stage,
    }),
  }),
  safety: section("Invariant", "Only the active run owns the row", {
    empty: phrase("When the owner is {owner}, the lease must not be {lease}", {
      lease,
      owner,
    }),
    held: runStage("A run with the row must be {stage}"),
    other: runStage("A run without the row must not be {stage}"),
    stale: staleMark("Forbid a stale release mark that is {mark}"),
  }),
  settle: section("Action", "Settle", {
    guard: phrase(
      "Require the run to be {held} if it owns the row and {other} otherwise",
      { held: stage, other: stage },
    ),
    request: phrase("Request settlement with {claim}", {
      claim: {
        "the owner's claim if present": "borrow",
        "the run's own claim": "own",
      },
    }),
    row: "On success, read the new owner from the returned row",
    ...outcome,
    stale: staleMark(
      "If a run other than the owner succeeds, turn the stale release mark {mark}",
    ),
  }),
  start: section("Initially", "Before either run takes the row", {
    age: leaseState("The lease is {lease}"),
    first: runStage("The first run is {stage}"),
    row: phrase("The owner is {owner}", { owner }),
    second: runStage("The second run is {stage}"),
    stale: staleMark("The stale release mark is {mark}"),
  }),
  take: section("Action", "Take", {
    cutoff: leaseState(
      "If a claim exists and the lease is {lease}, use the claim's write time as the cutoff",
    ),
    empty: leaseState("Try an unowned row when the lease is {lease}"),
    guard: runStage("Require a run that is {stage}"),
    later: "Otherwise use a cutoff after both runs' write times",
    other: phrase("Try the other run's row when its lease is {leases}", {
      leases: { ...ages, current: [false], expired: [true] },
    }),
    row: "On success, read the new owner from the claim that the grant returns",
    ...outcome,
    replace: phrase(
      "If the old lease was {lease}, mark the previous owner as {stage} on success",
      { lease, stage },
    ),
  }),
};

export type RefundRules = Bound<typeof vocabulary>;

export const bindTwoWorkers = vocabularyFor(vocabulary);
