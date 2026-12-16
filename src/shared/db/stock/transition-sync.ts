/** Stock-item status and quantity sync plans for allocation transitions. */

import type { TxScope } from "#db/client.ts";
import { readBatchOn } from "#db/read.ts";
import { equal } from "#db/select/expression.ts";
import type { Node } from "#db/select/shape.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { RowsStatement } from "#db/sql.ts";
import {
  activeAllocationsForItemsQuery,
  activeAllocationsWithWindowsQuery,
  type LiveAllocationItem,
  stockItemsByIdsQuery,
} from "#db/stock/allocation-guards.ts";
import {
  type PlaintextStockItemWrite,
  unitStatusWrite,
} from "#db/stock/tx-writes.ts";
import { mapNotNullish, partition, requiredMapValue } from "#fp";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { checkOutTransitionRefusal } from "#shared/stock/allocation-checks.ts";
import type { StockAllocationWarning } from "#shared/stock/allocation-wire.ts";
import {
  type ActiveAllocationInterval,
  type AllocationCheckFailure,
  groupAllocationsByItem,
} from "#shared/stock/allocations.ts";
import { peakOverlappingQuantity } from "#shared/stock/custody-calendar.ts";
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

type TransitionItem = Pick<
  LiveAllocationItem,
  "id" | "quantity" | "revision" | "status" | "trackingMode"
>;

type WindowedActiveRow = ActiveAllocationInterval & { readonly id: number };

const TRANSITION_ITEM_COLS = [
  "id",
  "quantity",
  "revision",
  "status",
  "trackingMode",
] as const;

const planUnitSync = (
  item: TransitionItem,
  event: StockAllocationEvent,
  remainingReserved: number,
  sku: string,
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
  if (event === "mark_lost" && item.status === "checked_out") {
    return {
      warning:
        remainingReserved > 0
          ? {
              affectedCount: remainingReserved,
              kind: "unit_future_reservations",
              sku,
            }
          : null,
      writes: [unitStatusWrite(item, "missing")],
    };
  }
  return null;
};

const planBulkLossSync = (
  item: TransitionItem & { readonly sku: string },
  remainingActive: readonly ActiveAllocationInterval[],
  totalQuantity: number,
  today: DateString,
): PlannedItemSync => {
  const nextQuantity = Math.max(0, item.quantity - totalQuantity);
  const peak = peakOverlappingQuantity(remainingActive, null, today).peak;
  return {
    warning:
      peak > nextQuantity
        ? {
            affectedCount: peak - nextQuantity,
            kind: "bulk_future_shortage",
            sku: item.sku,
          }
        : null,
    writes: [
      {
        changes: { quantity: nextQuantity, revision: item.revision + 1 },
        guard: (live: Node<"stock_items">) =>
          equal(live.revision, item.revision),
        id: item.id,
      },
    ],
  };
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
  event: StockAllocationEvent,
  reservedFor: (item: TransitionItem) => number,
): readonly PlannedItemSync[] =>
  mapNotNullish((item: TransitionItem): PlannedItemSync | null =>
    item.trackingMode === UNIT_TRACKING_MODE
      ? planUnitSync(item, event, reservedFor(item), "")
      : null,
  )(items);

const readItemSyncBatchOn = <ItemRow, ActiveRow>(
  tx: TxScope,
  itemsQuery: RowsStatement<ItemRow>,
  activeQuery: RowsStatement<ActiveRow>,
) => readBatchOn(tx, [itemsQuery, activeQuery]);

/** Validate checkout capacity and compute item status/quantity sync writes for
 *  a batch of allocation transitions in one batched read round trip. */
export const planItemSyncsOn = async (
  tx: TxScope,
  event: StockAllocationEvent,
  quantitiesByItem: ReadonlyMap<number, number>,
  transitioningIds: ReadonlySet<number>,
): Promise<Result<readonly PlannedItemSync[], AllocationCheckFailure>> => {
  const itemIds = [...quantitiesByItem.keys()];
  const baseItems = stockItemsByIdsQuery(itemIds);
  const timezone = settingsRead.timezone;
  const today = todayDateInTz(timezone);
  if (event === "mark_lost" || event === "check_out") {
    const [items, activeRows] = await readItemSyncBatchOn(
      tx,
      baseItems.pick(...TRANSITION_ITEM_COLS, "sku"),
      activeAllocationsWithWindowsQuery(itemIds),
    );
    const activeByItem = groupAllocationsByItem(activeRows, timezone);
    if (event === "check_out") {
      const refusal = checkOutRefusalOrNull(
        items,
        activeByItem,
        transitioningIds,
        today,
      );
      if (refusal !== null) return errorResult(refusal);
      return okResult(planUnitSyncs(items, event, () => 0));
    }
    return okResult(
      mapNotNullish((item: (typeof items)[number]): PlannedItemSync | null => {
        const rows = requiredMapValue(activeByItem, item.id);
        return item.trackingMode === UNIT_TRACKING_MODE
          ? planUnitSync(
              item,
              event,
              remainingReservedCount(rows, transitioningIds),
              item.sku,
            )
          : planBulkLossSync(
              item,
              rows.filter((row) => !transitioningIds.has(row.id)),
              requiredMapValue(quantitiesByItem, item.id),
              today,
            );
      })(items),
    );
  }
  const [items, activeRows] = await readItemSyncBatchOn(
    tx,
    baseItems.pick(...TRANSITION_ITEM_COLS),
    activeAllocationsForItemsQuery(itemIds).pick(
      "id",
      "quantity",
      "status",
      "stockItemId",
    ),
  );
  const activeByItem = Map.groupBy(activeRows, (row) => row.stockItemId);
  return okResult(
    planUnitSyncs(items, event, (item) =>
      remainingReservedCount(
        requiredMapValue(activeByItem, item.id),
        transitioningIds,
      ),
    ),
  );
};
