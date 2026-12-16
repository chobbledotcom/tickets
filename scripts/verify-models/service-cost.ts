import { mapValues } from "@std/collections/map-values";
import { SERVICE_COST_MACHINE } from "#db/attendees/service-cost-machine-spec.ts";
import {
  matchesStoredCostReplay,
  planServiceCost,
  planServiceCostAdjustment,
  type RecordServiceCostInput,
  type ServiceCostPlan,
  type StoredCostReplay,
  serviceCostAccount,
  serviceCostBalance,
  serviceCostReplayReceipt,
} from "#db/attendees/service-cost-rules.ts";
import { requiredMapValue } from "#fp";
import {
  corruptOneFact,
  modelDataFor,
  type TlaFact,
  tlaRecordModuleFor,
} from "#scripts/verify-models/data.ts";
import type { AccountRef } from "#shared/ledger/types.ts";

/* jscpd:ignore-start -- static data, not code */
const legFields = {
  destination: "Str",
  occurredAt: "Str",
  source: "Str",
  units: "Int",
} as const;
const startFields = {
  ...legFields,
  account: "Str",
  costId: "Int",
  date: "Str",
  requested: "Int",
} as const;
const beforeFields = {
  before: "Int",
  costId: "Int",
  kind: "Str",
  revision: "Int",
} as const;
const changeFields = {
  ...beforeFields,
  ...legFields,
  after: "Int",
  afterRevision: "Int",
  linked: "Bool",
  seen: "Int",
  target: "Int",
} as const;
const replayFields = {
  ...beforeFields,
  probe: "Str",
  replyAmount: "Int",
  replyDate: "Str",
  replyId: "Int",
} as const;
/* jscpd:ignore-end */

type Change = TlaFact<typeof changeFields>;
type Replay = TlaFact<typeof replayFields>;
const render = tlaRecordModuleFor(
  "ServiceCostLifecycleData",
  ["CostStarts", startFields],
  ["CostChanges", changeFields],
  ["CostReplays", replayFields],
);

/** The account and date come from the example, not the plan under test. */
const originals = [
  { account: "cost:3", costId: 7, date: "2026-08-01T00:00:00Z", listingId: 3 },
  {
    account: "business_cost:9",
    costId: 17,
    date: "2026-12-31T23:59:59Z",
    listingId: null,
  },
];
const later = "2027-01-01T00:00:00Z";

const inputFor = (
  original: (typeof originals)[number],
): RecordServiceCostInput => ({
  amount: 25,
  listingId: original.listingId,
  memo: "Travel",
  occurredAt: original.date,
  reference: `form-${original.costId}`,
  servicingId: 9,
});

const accountName = ({ type, id }: AccountRef) => `${type}:${id}`;
const legOf = ({ leg, occurredAt }: ServiceCostPlan) => ({
  destination: accountName(leg.destination),
  occurredAt,
  source: accountName(leg.source),
  units: leg.amount,
});

const starts = originals.map((original) => {
  const input = inputFor(original);
  return {
    account: original.account,
    costId: original.costId,
    date: original.date,
    requested: input.amount,
    ...legOf(planServiceCost(input)),
  };
});

/** Newest first, as the ledger query returns them. Each prefix can end in a reversal. */
const histories = [
  [25],
  [15, 25],
  [-15, 15, 25],
  [-25, 25],
  [-40, 15, 25],
  [-25, -15, 15, 25],
];

const snapshots = originals.flatMap((original) =>
  histories.map((history) => {
    const input = inputFor(original);
    const { costId } = original;
    const group = history.map((amount, index) => ({
      amount,
      id: costId + history.length - 1 - index,
    }));
    const balance = serviceCostBalance(group);
    return {
      before: balance.amount,
      costId,
      group,
      input,
      revision: balance.revision,
    };
  }),
);

type Snapshot = (typeof snapshots)[number];
type Attempt = { snapshot: Snapshot; seen: number | null; target: number };

/** A missing revision and the original form both test the stale path. */
const attempts = snapshots.flatMap((snapshot): Attempt[] => {
  const { before, costId, revision } = snapshot;
  const old = costId === revision ? null : costId;
  const request = (target: number, seen: number | null) => ({
    seen,
    snapshot,
    target,
  });
  return [
    ...SERVICE_COST_MACHINE.events.map((event) =>
      request(event.target(before), event.fresh ? revision : old),
    ),
    ...(before === 0 ? [] : [request(before, revision), request(0, old)]),
    ...(revision === costId
      ? [
          request(0, revision + 1),
          request(1, revision),
          request(Number.MAX_SAFE_INTEGER, revision),
        ]
      : []),
  ];
});

/** The query assigns a new transfer id. Supply the next example id and read
 * the amount and revision through the same rule as the cost list. */
const changeOf = (
  { snapshot, seen, target }: Attempt,
  overrides: Partial<Parameters<typeof planServiceCostAdjustment>[0]> = {},
): Change => {
  const { before, costId, group, input, revision } = snapshot;
  const plan = planServiceCostAdjustment(
    {
      account: serviceCostAccount(input),
      amount: before,
      costId,
      occurredAt: input.occurredAt,
      revision,
      ...overrides,
    },
    target,
    seen,
  );
  const request = {
    before,
    costId,
    kind: plan.kind,
    revision,
    seen: seen ?? 0,
    target,
  };
  switch (plan.kind) {
    case "post": {
      const { amount, source } = plan.leg;
      const signed = source.type === "external" ? -amount : amount;
      const after = serviceCostBalance([
        { amount: signed, id: revision + 1 },
        ...group,
      ]);
      return {
        ...request,
        ...legOf(plan),
        after: after.amount,
        afterRevision: after.revision,
        linked: plan.memo === `\x00svc_adj:${costId}`,
      };
    }
    case "saved":
    case "stale":
    case "reversed":
      return {
        ...request,
        after: plan.kind === "stale" ? plan.amount : before,
        afterRevision: revision,
        destination: "",
        linked: false,
        occurredAt: "",
        source: "",
        units: 0,
      };
  }
};

/** A missing cost row retains the original transfer but no event identity. */
const replayOf = (
  snapshot: Snapshot,
  probe: string,
  patch: Partial<RecordServiceCostInput>,
  deleted = false,
): Replay => {
  const { before, costId, group, input, revision } = snapshot;
  const stored: StoredCostReplay = {
    amount: input.amount,
    listingId: deleted ? null : input.listingId,
    memo: deleted ? null : input.memo,
    occurredAt: deleted ? null : input.occurredAt,
    servicingId: deleted ? null : input.servicingId,
    transferId: costId,
  };
  const request = { before, costId, probe, revision };
  if (!matchesStoredCostReplay(stored, { ...input, ...patch })) {
    return {
      ...request,
      kind: "mismatch",
      replyAmount: -1,
      replyDate: "",
      replyId: 0,
    };
  }
  const balances = new Map([[costId, serviceCostBalance(group)]]);
  const reply = serviceCostReplayReceipt(stored, (id) =>
    requiredMapValue(balances, id),
  );
  return {
    ...request,
    kind: reply.kind,
    replyAmount: reply.amount,
    replyDate: reply.occurredAt,
    replyId: reply.id,
  };
};

const replays = snapshots.flatMap((snapshot) => {
  const probe = (name: string, patch: Partial<RecordServiceCostInput>) =>
    replayOf(snapshot, name, patch);
  return [
    probe("same", {}),
    probe("rescheduled", { occurredAt: later }),
    ...(snapshot.costId === snapshot.revision
      ? [
          probe("amount", { amount: 40 }),
          probe("memo", { memo: "Repair" }),
          probe("event", { servicingId: 10 }),
          probe("listing", { listingId: 4 }),
          replayOf(snapshot, "deleted", {}, true),
        ]
      : []),
  ];
});

const decisions = attempts.map((attempt) => ({
  attempt,
  change: changeOf(attempt),
}));
const changes = decisions.map(({ change }) => change);
export const serviceCostData = modelDataFor(() =>
  render(starts, changes, replays),
);

const fault = <T>(
  rows: readonly T[],
  match: (row: T) => boolean,
  replace: (row: T) => T,
) =>
  corruptOneFact(
    rows,
    match,
    "No service event cost matches the fault.",
    replace,
  );

export const shortOriginal = modelDataFor(() =>
  render(
    fault(
      starts,
      (row) => row.costId === 7,
      (row) => ({ ...row, units: 24 }),
    ),
    changes,
    replays,
  ),
);

type AdjustmentFault = {
  request: readonly [
    revision: number,
    before: number,
    target: number,
    seen: number,
  ];
  snapshot?: Parameters<typeof changeOf>[1];
  result?: Partial<Change>;
};

/* jscpd:ignore-start -- static data, not code */
const adjustmentFaults = {
  lateCorrection: { request: [7, 25, 40, 7], snapshot: { occurredAt: later } },
  movedReversal: {
    request: [17, 25, 0, 17],
    snapshot: { account: { id: "3", type: "cost" } },
  },
  oldRevision: { request: [8, 40, 25, 8], result: { afterRevision: 8 } },
  reopenedCost: {
    request: [10, 0, 25, 10],
    result: {
      after: 25,
      afterRevision: 11,
      destination: "external:world",
      kind: "post",
      linked: true,
      source: "cost:3",
      units: 25,
    },
  },
  shortCorrection: { request: [7, 25, 40, 7], result: { units: 14 } },
  staleCorrection: { request: [9, 25, 40, 7], snapshot: { revision: 7 } },
} satisfies Record<string, AdjustmentFault>;
/* jscpd:ignore-end */

/** Change one adjustment, not the request or the independent original. */
const badChange = ({
  request: [revision, before, target, seen],
  snapshot,
  result,
}: AdjustmentFault) =>
  modelDataFor(() => {
    const changed = fault(
      decisions,
      ({ change }) =>
        change.revision === revision &&
        change.before === before &&
        change.target === target &&
        change.seen === seen,
      ({ attempt }) => ({
        attempt,
        change: {
          ...changeOf(attempt, snapshot),
          ...(result?.kind === "post"
            ? { occurredAt: attempt.snapshot.input.occurredAt }
            : {}),
          ...result,
        },
      }),
    );
    return render(
      starts,
      changed.map(({ change }) => change),
      replays,
    );
  });

export const {
  shortCorrection,
  lateCorrection,
  movedReversal,
  oldRevision,
  staleCorrection,
  reopenedCost,
} = mapValues(adjustmentFaults, badChange);

const badReplay = (revision: number, probe: string, fields: Partial<Replay>) =>
  modelDataFor(() =>
    render(
      starts,
      changes,
      fault(
        replays,
        (row) => row.revision === revision && row.probe === probe,
        (row) => ({ ...row, ...fields }),
      ),
    ),
  );

export const deletedReplay = badReplay(7, "deleted", {
  kind: "replayed",
  replyAmount: 25,
  replyDate: "2026-08-01T00:00:00Z",
  replyId: 7,
});
export const originalReplay = badReplay(20, "same", { replyAmount: 25 });
