import { FakeTime } from "@std/testing/time";
import { setAdminFeatureEnabled } from "#db/admin-features.ts";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { liveHoldsQuery } from "#db/stock/hold-reads.ts";
import { createStockHold, releaseStockHold } from "#db/stock/holds.ts";
import { stockItemWrites } from "#db/stock/items.ts";
import { mapSequential, sumOf } from "#fp";
import { beforeAfterFields } from "#scripts/verify-models/data.ts";
import {
  addLocation,
  itemForm,
  writeOutcome,
} from "#scripts/verify-models/stock/fixtures.ts";
import {
  linkTrailModel,
  observedSteps,
  stockTrail,
} from "#scripts/verify-models/stock/link-model.ts";
import { MODEL_TIME } from "#scripts/verify-models/subscriptions/environment.ts";
import { addDays } from "#shared/dates.ts";
import { requireValue } from "#shared/required-value.ts";
import { requireSuccess } from "#shared/result.ts";
import {
  freeStockQuantity,
  holdRefusal,
  holdState,
  type StockHold,
} from "#shared/stock/holds.ts";
import { MAX_STOCK_QUANTITY } from "#shared/stock/primitives.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { todayDateInTz } from "#shared/timezone.ts";

/* jscpd:ignore-start -- static data, not code */
const fields = {
  ...beforeAfterFields({
    count: "Int",
    held: "Int",
    owner: "Str",
    quantity: "Int",
    revision: "Int",
    status: "Str",
  }),
  action: "Str",
  capacity: "Int",
  eligible: "Bool",
  name: "Str",
  outcome: "Str",
  requested: "Int",
} as const;

/** Initial quantity, command and person. The two refusals have different winners. */
const batch = [
  [2, "claim", "Ada"],
  [2, "claim", "Ben"],
  [2, "release", "Ada"],
  [2, "claim", "Ben"],
  [2, "lastDay", "Ben"],
  [2, "claim", "Ada"],
  [2, "expire", "Ben"],
  [2, "claim", "Cara"],
] as const;
const sharedBatch = [
  [5, "claim", "Ada", 2],
  [5, "claim", "Ben", 1],
  [5, "claim", "Cara", 3],
  [5, "release", "Ada", 2],
  [5, "lastDay", "Ben", 1],
  [5, "expire", "Ben", 1],
] as const;
/* jscpd:ignore-end */

const [first, compete, release, , lastDay, , expire] = batch;
const victims = {
  earlyExpiry: lastDay,
  lateExpiry: expire,
  missedRelease: release,
};
type Fault = keyof typeof victims;
type Command = readonly [number, (typeof batch)[number][1], string, number?];
const trail: readonly Command[] = [
  ...batch,
  ...[1, MAX_STOCK_QUANTITY].flatMap((size) =>
    batch.map(([, action, name]) => [size, action, name] as const),
  ),
  ...sharedBatch,
  [0, "claim", "Ada"],
];

const today = () => todayDateInTz(settingsRead.timezone);
const heldUnits = sumOf((hold: StockHold) => hold.quantity);

/** Count every live row. The sum alone cannot distinguish two partial holds. */
const stored = async (id: number) => {
  const [[row], holds] = await readBatchPrimary([
    from(tables.stock_items)
      .where({ id })
      .pick("quantity", "revision", "status"),
    liveHoldsQuery(today(), [id]),
  ]);
  const item = requireValue(row, `Missing stock item ${id}`);
  return {
    holds,
    state: {
      ...item,
      count: holds.length,
      held: heldUnits(holds),
      owner: holds
        .map((hold) => hold.heldFor)
        .toSorted()
        .join(","),
    },
  };
};

/** A fault changes only the final request or the day of the final read. */
const send = async (
  stockItemId: number,
  [, action, name]: Command,
  requested: number,
  before: Awaited<ReturnType<typeof stored>>,
  clock: FakeTime,
  fault: Fault | undefined,
) => {
  if (action === "claim") {
    const result = await createStockHold({
      heldFor: name,
      idempotencyKey: `supply_${stockItemId}_${name}_${before.state.owner}`,
      lastDay: addDays(today(), 1),
      quantity: requested,
      revision: before.state.revision,
      stockItemId,
    });
    return result.ok ? "written" : holdRefusal(result.error).code;
  }
  const hold = requireValue(
    before.holds.find((row) => row.heldFor === name),
    `Missing hold for ${name}`,
  );
  if (action === "release") {
    return writeOutcome(
      await releaseStockHold({
        holdId: hold.id,
        revision: hold.revision + Number(fault === "missedRelease"),
        stockItemId,
      }),
    );
  }
  const days = fault === "earlyExpiry" ? 2 : fault === "lateExpiry" ? 0 : 1;
  clock.tick(days * DAY_MS);
  return holdState(hold, today());
};

const observe = stockTrail<Command, Fault>()(async (commands, faultFor) => {
  await setAdminFeatureEnabled("warehouse", true);
  const site = await addLocation("SITE", "");
  using clock = new FakeTime(MODEL_TIME);
  const perItem = async ([capacity, attempts]: [number, Command[]]) => {
    const { id } = requireSuccess(
      await stockItemWrites.create({
        ...itemForm(`S${capacity}`, site.id, null),
        quantity: capacity,
        trackingMode: capacity === 1 ? "unit" : "bulk",
      }),
    );
    return observedSteps(
      () => stored(id),
      async (command: Command, before) => {
        const [, action, name, requested = Math.max(1, capacity)] = command;
        const outcome = await send(
          id,
          command,
          requested,
          before,
          clock,
          faultFor(command),
        );
        return {
          action,
          capacity,
          eligible: freeStockQuantity(before.state, before.state.held) > 0,
          name,
          outcome,
          requested,
        };
      },
    )(attempts);
  };
  const groups = Map.groupBy(commands, ([capacity]) => capacity);
  return (await mapSequential(perItem)([...groups])).flat();
});

export const stockSupplyModel = linkTrailModel({
  factSet: "CommandFacts",
  fields,
  initialFault: { beforeHeld: -1 },
  moduleName: "StockSupplyConservationData",
  observe,
  patches: {
    duplicate: [
      compete,
      {
        afterCount: 2,
        afterHeld: 4,
        afterOwner: "Ada,Ben",
        outcome: "written",
      },
    ],
    partial: [first, { afterHeld: 1 }],
    removed: [first, { afterQuantity: 0 }],
  },
  trail,
  victims,
});
