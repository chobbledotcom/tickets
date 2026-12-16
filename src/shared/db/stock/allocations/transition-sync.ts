/** Stock-item status and quantity sync plans for allocation transitions. */

import { pick } from "@std/collections/pick";
import type { TxScope } from "#db/client.ts";
import { readBatchOn } from "#db/read.ts";
import { equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { RowsStatement } from "#db/sql.ts";
import {
  activeAllocationsForItemsQuery,
  activeAllocationsWithWindowsQuery,
  type LiveAllocationItem,
  stockItemsByIdsQuery,
} from "#db/stock/allocations/guards.ts";
import {
  type PlaintextStockItemWrite,
  unitStatusWrite,
} from "#db/stock/tx-writes.ts";
import { byId, mapNotNullish, partition, requiredMapValue } from "#fp";
import type { ReturnDestinationConflict } from "#shared/records/stock-allocations.ts";
import {
  errorResult,
  okResult,
  type Result,
  requireSuccess,
} from "#shared/result.ts";
import { checkOutTransitionRefusal } from "#shared/stock/allocations/checks.ts";
import {
  analyzeAllocationLossImpact,
  lossImpactPreviewToken,
} from "#shared/stock/allocations/loss-impact.ts";
import {
  type ActiveAllocationInterval,
  type AllocationCheckFailure,
  groupAllocationsByItem,
} from "#shared/stock/allocations/rules.ts";
import type { StockAllocationWarning } from "#shared/stock/allocations/wire.ts";
import type {
  StockAllocationEvent,
  StockAllocationStatus,
} from "#shared/stock/machines.ts";
import { UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";

export type PlannedItemSync = {
  readonly warning: StockAllocationWarning | null;
  readonly writes: readonly PlaintextStockItemWrite[];
};

export type PlanItemSyncsSuccess = {
  readonly returnedUnitIds: ReadonlySet<number>;
  readonly syncs: readonly PlannedItemSync[];
};

export type PlanItemSyncsError =
  | AllocationCheckFailure
  | ReturnDestinationConflict
  | { readonly code: "loss_preview_changed" };

type TransitionItem = Pick<
  LiveAllocationItem,
  "id" | "quantity" | "revision" | "status" | "trackingMode"
>;

type WindowedActiveRow = ActiveAllocationInterval & { readonly id: number };

const EMPTY_IDS: ReadonlySet<number> = new Set();

const TRANSITION_ITEM_COLS = [
  "id",
  "quantity",
  "revision",
  "status",
  "trackingMode",
] as const;

const planUnitSync = (
  item: TransitionItem,
  event: Exclude<StockAllocationEvent, "mark_lost">,
  remainingReserved: number,
): PlannedItemSync | null => {
  if (event === "check_out" && item.status !== "checked_out") {
    return { warning: null, writes: [unitStatusWrite(item, "checked_out")] };
  }
  if (
    event === "cancel" &&
    remainingReserved === 0 &&
    item.status === "reserved"
  ) {
    return { warning: null, writes: [unitStatusWrite(item, "available")] };
  }
  if (event === "return" && item.status === "checked_out") {
    return {
      warning: null,
      writes: [
        unitStatusWrite(item, "available"),
        ...(remainingReserved > 0
          ? [
              unitStatusWrite(
                {
                  id: item.id,
                  revision: item.revision + 1,
                  status: "available",
                },
                "reserved",
              ),
            ]
          : []),
      ],
    };
  }
  return null;
};

type LossPreviewExpectation = {
  readonly losingAllocationId: number;
  readonly losingRevision: number;
  readonly token: string;
};

const planLossSync = (
  item: TransitionItem & { readonly sku: string },
  remainingActive: readonly WindowedActiveRow[],
  losingQuantity: number,
  today: DateString,
  expectedPreview?: LossPreviewExpectation,
): Result<PlannedItemSync, { readonly code: "loss_preview_changed" }> => {
  const impact = analyzeAllocationLossImpact({
    item,
    losingQuantity,
    remainingActive,
    today,
  });
  if (expectedPreview !== undefined) {
    const liveToken = lossImpactPreviewToken({
      impact,
      itemId: item.id,
      losingAllocationId: expectedPreview.losingAllocationId,
      losingQuantity,
      losingRevision: expectedPreview.losingRevision,
      today,
    });
    if (liveToken !== expectedPreview.token) {
      return errorResult({ code: "loss_preview_changed" });
    }
  }
  if (item.trackingMode === UNIT_TRACKING_MODE) {
    return okResult({
      warning: impact.warning,
      writes: [unitStatusWrite(item, "missing")],
    });
  }
  return okResult({
    warning: impact.warning,
    writes: [
      {
        changes: { quantity: impact.afterSupply, revision: item.revision + 1 },
        guard: (live: Node<"stock_items">) =>
          equal(live.revision, item.revision),
        id: item.id,
      },
    ],
  });
};

const checkOutRefusalOrNull = (
  items: readonly TransitionItem[],
  activeByItem: ReadonlyMap<number, readonly WindowedActiveRow[]>,
  transitioningIds: ReadonlySet<number>,
  today: DateString,
): AllocationCheckFailure | null => {
  for (const item of items) {
    const [moving, remainingActive] = partition((row: WindowedActiveRow) =>
      transitioningIds.has(row.id),
    )(requiredMapValue(activeByItem, item.id));
    const check = checkOutTransitionRefusal({
      item,
      proposals: moving.map((row) => ({
        quantity: row.quantity,
        status: "checked_out" as const,
        window: row.window,
      })),
      remainingActive,
      today,
    });
    if (!check.ok) return check.error;
  }
  return null;
};

const remainingReservedCount = (
  rows: readonly {
    readonly id: number;
    readonly status: StockAllocationStatus;
  }[],
  transitioningIds: ReadonlySet<number>,
): number =>
  rows.filter(
    (row) => !transitioningIds.has(row.id) && row.status === "reserved",
  ).length;

const planUnitSyncs = (
  items: readonly TransitionItem[],
  event: Exclude<StockAllocationEvent, "mark_lost">,
  reservedFor: (item: TransitionItem) => number,
): readonly PlannedItemSync[] =>
  mapNotNullish((item: TransitionItem): PlannedItemSync | null =>
    item.trackingMode === UNIT_TRACKING_MODE
      ? planUnitSync(item, event, reservedFor(item))
      : null,
  )(items);

const readItemSyncBatchOn = <ItemRow, ActiveRow>(
  tx: TxScope,
  itemsQuery: RowsStatement<ItemRow>,
  activeQuery: RowsStatement<ActiveRow>,
) => readBatchOn(tx, [itemsQuery, activeQuery]);

const checkExpectedReturnLocations = (
  expectedLocations: readonly {
    readonly expectedLocationId: number;
    readonly stockItemId: number;
  }[],
  itemsById: ReadonlyMap<
    number,
    {
      readonly locationId: number;
      readonly locationPath: string;
      readonly sku: string;
    }
  >,
): ReturnDestinationConflict | null => {
  for (const expected of expectedLocations) {
    const item = requiredMapValue(itemsById, expected.stockItemId);
    if (item.locationId !== expected.expectedLocationId) {
      return {
        code: "return_destination_changed",
        currentLocationId: item.locationId,
        currentLocationPath: item.locationPath,
        expectedLocationId: expected.expectedLocationId,
        sku: item.sku,
      };
    }
  }
  return null;
};

/** Validate checkout capacity, return destinations, or loss preview tokens and
 *  compute item status/quantity sync writes in one batched read round trip. */
type ItemSyncBaseInput = {
  readonly expectedPreview?: LossPreviewExpectation | undefined;
  readonly quantitiesByItem: ReadonlyMap<number, number>;
  readonly transitioningIds: ReadonlySet<number>;
};

const planWindowedItemSyncsOn = async (
  tx: TxScope,
  input: ItemSyncBaseInput & {
    readonly event: "check_out" | "mark_lost";
    readonly itemIds: readonly number[];
    readonly timezone: string;
    readonly today: DateString;
  },
): Promise<Result<PlanItemSyncsSuccess, PlanItemSyncsError>> => {
  const [items, activeRows] = await readItemSyncBatchOn(
    tx,
    stockItemsByIdsQuery(input.itemIds).pick(...TRANSITION_ITEM_COLS, "sku"),
    activeAllocationsWithWindowsQuery(input.itemIds),
  );
  const activeByItem = groupAllocationsByItem(activeRows, input.timezone);
  if (input.event === "check_out") {
    const refusal = checkOutRefusalOrNull(
      items,
      activeByItem,
      input.transitioningIds,
      input.today,
    );
    return refusal !== null
      ? errorResult(refusal)
      : okResult({
          returnedUnitIds: EMPTY_IDS,
          syncs: planUnitSyncs(items, input.event, () => 0),
        });
  }
  const results = items.map((item) => {
    const remaining = requiredMapValue(activeByItem, item.id).filter(
      (row) => !input.transitioningIds.has(row.id),
    );
    return planLossSync(
      item,
      remaining,
      requiredMapValue(input.quantitiesByItem, item.id),
      input.today,
      input.expectedPreview,
    );
  });
  const failed = results.find((entry) => !entry.ok);
  if (failed !== undefined && !failed.ok) return failed;
  return okResult({
    returnedUnitIds: EMPTY_IDS,
    syncs: results.map((entry) => requireSuccess(entry)),
  });
};

export const planItemSyncsOn = async (
  tx: TxScope,
  input: ItemSyncBaseInput & {
    readonly event: StockAllocationEvent;
    readonly expectedLocations: readonly {
      readonly expectedLocationId: number;
      readonly stockItemId: number;
    }[];
  },
): Promise<Result<PlanItemSyncsSuccess, PlanItemSyncsError>> => {
  const { event, expectedLocations, quantitiesByItem, transitioningIds } =
    input;
  const itemIds = [...quantitiesByItem.keys()];
  const timezone = settingsRead.timezone;
  const today = todayDateInTz(timezone);
  if (event === "mark_lost" || event === "check_out") {
    return planWindowedItemSyncsOn(tx, {
      event,
      expectedPreview: input.expectedPreview,
      itemIds,
      quantitiesByItem,
      timezone,
      today,
      transitioningIds,
    });
  }
  const [items, activeRows] = await readItemSyncBatchOn(
    tx,
    from(tables.stock_items, { location: {} })
      .where({ id: itemIds })
      .select((item) => ({
        ...pick(item, [...TRANSITION_ITEM_COLS, "sku"]),
        locationId: item.locationId,
        locationPath: item.location.path,
      })),
    activeAllocationsForItemsQuery(itemIds).pick(
      "id",
      "quantity",
      "status",
      "stockItemId",
    ),
  );
  if (event === "return") {
    const drift = checkExpectedReturnLocations(expectedLocations, byId(items));
    if (drift !== null) return errorResult(drift);
  }
  const activeByItem = Map.groupBy(activeRows, (row) => row.stockItemId);
  return okResult({
    returnedUnitIds:
      event === "return"
        ? new Set(
            items
              .filter((item) => item.trackingMode === UNIT_TRACKING_MODE)
              .map((item) => item.id),
          )
        : EMPTY_IDS,
    syncs: planUnitSyncs(items, event, (item) =>
      remainingReservedCount(
        requiredMapValue(activeByItem, item.id),
        transitioningIds,
      ),
    ),
  });
};
