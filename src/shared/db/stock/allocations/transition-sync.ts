/** Stock-item status and quantity sync plans for allocation transitions. */

import { pick } from "@std/collections/pick";
import { constantTimeEqual } from "#crypto/utils.ts";
import type { TxScope } from "#db/client.ts";
import { readBatchOn } from "#db/read.ts";
import { equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  activeAllocationsForItemsQuery,
  activeAllocationsWithWindowsQuery,
  type LiveAllocationItem,
  stockItemsByIdsQuery,
} from "#db/stock/allocations/guards.ts";
import { reviewAllocationLoss } from "#db/stock/allocations/loss.ts";
import type { TransitionAllocationsInput } from "#db/stock/allocations/transitions.ts";
import { activeHoldRowsQuery } from "#db/stock/hold-reads.ts";
import {
  orderStatusWrites,
  type PlaintextStockItemWrite,
} from "#db/stock/tx-writes.ts";
import { byId, partition, requiredMapValue } from "#fp";
import { firstOf } from "#shared/required-value.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { checkOutTransitionRefusal } from "#shared/stock/allocations/checks.ts";
import type { LossHold } from "#shared/stock/allocations/loss-impact.ts";
import {
  type ActiveAllocationInterval,
  type AllocationCheckFailure,
  type ExpectedReturnLocation,
  groupAllocationsByItem,
  type ReturnDestinationConflict,
  returnDestinationConflictOrNull,
} from "#shared/stock/allocations/rules.ts";
import type { StockAllocationWarning } from "#shared/stock/allocations/wire.ts";
import { type HoldInterval, holdIntervals } from "#shared/stock/holds.ts";
import { UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";

type PlanItemSyncsSuccess = {
  readonly warnings: readonly StockAllocationWarning[];
  readonly writes: readonly PlaintextStockItemWrite[];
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

const TRANSITION_ITEM_COLS = [
  "id",
  "quantity",
  "revision",
  "status",
  "trackingMode",
] as const;

const planLossSync = (
  item: TransitionItem & { readonly sku: string },
  remainingActive: readonly WindowedActiveRow[],
  holds: readonly LossHold[],
  losingQuantity: number,
  today: DateString,
  transition: Extract<TransitionAllocationsInput, { event: "mark_lost" }>,
): Result<PlanItemSyncsSuccess, { readonly code: "loss_preview_changed" }> => {
  const { impact, previewToken } = reviewAllocationLoss({
    allocation: { ...transition.targets[0], quantity: losingQuantity },
    holds,
    item,
    remainingActive,
    today,
  });
  if (!constantTimeEqual(previewToken, transition.expectedPreviewToken)) {
    return errorResult({ code: "loss_preview_changed" });
  }
  const warnings = impact.warning === null ? [] : [impact.warning];
  if (item.trackingMode === UNIT_TRACKING_MODE) {
    return okResult({
      warnings,
      writes: orderStatusWrites(item, "mark_lost", false),
    });
  }
  return okResult({
    warnings,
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
  holds: readonly HoldInterval[],
  transitioningIds: ReadonlySet<number>,
  today: DateString,
): AllocationCheckFailure | null => {
  const holdsByItem = Map.groupBy(holds, (hold) => hold.stockItemId);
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
      remainingActive: [
        ...remainingActive,
        ...holdIntervals(holdsByItem.get(item.id) ?? []),
      ],
      today,
    });
    if (!check.ok) return check.error;
  }
  return null;
};

/** Validate checkout capacity, return destinations, or loss preview tokens and
 *  compute item status/quantity sync writes in one batched read round trip. */
type ItemSyncBaseInput = {
  readonly transition: TransitionAllocationsInput;
  readonly quantitiesByItem: ReadonlyMap<number, number>;
  readonly transitioningIds: ReadonlySet<number>;
};

const planOrderSync = (
  items: readonly TransitionItem[],
  custody: "check_out" | "return" | null,
  reserved?: ReadonlySet<number>,
) =>
  okResult({
    warnings: [],
    writes: items.flatMap((item) =>
      orderStatusWrites(item, custody, reserved?.has(item.id) ?? false),
    ),
  });

const planWindowedItemSyncsOn = async (
  tx: TxScope,
  input: ItemSyncBaseInput & {
    readonly itemIds: readonly number[];
    readonly timezone: string;
    readonly today: DateString;
  },
): Promise<Result<PlanItemSyncsSuccess, PlanItemSyncsError>> => {
  const [items, activeRows, holds] = await readBatchOn(tx, [
    stockItemsByIdsQuery(input.itemIds).pick(...TRANSITION_ITEM_COLS, "sku"),
    activeAllocationsWithWindowsQuery(input.itemIds),
    activeHoldRowsQuery(input.today, input.itemIds),
  ]);
  const activeByItem = groupAllocationsByItem(activeRows, input.timezone);
  const { transition } = input;
  if (transition.event !== "mark_lost") {
    const refusal = checkOutRefusalOrNull(
      items,
      activeByItem,
      holds,
      input.transitioningIds,
      input.today,
    );
    return refusal !== null
      ? errorResult(refusal)
      : planOrderSync(items, "check_out");
  }
  const [item] = firstOf(items, "A loss requires one stock item");
  const remaining = requiredMapValue(activeByItem, item.id).filter(
    (row) => !input.transitioningIds.has(row.id),
  );
  return planLossSync(
    item,
    remaining,
    holds,
    requiredMapValue(input.quantitiesByItem, item.id),
    input.today,
    transition,
  );
};

export const planItemSyncsOn = async (
  tx: TxScope,
  input: ItemSyncBaseInput & {
    readonly expectedLocations: readonly (ExpectedReturnLocation & {
      readonly stockItemId: number;
    })[];
  },
): Promise<Result<PlanItemSyncsSuccess, PlanItemSyncsError>> => {
  const { expectedLocations, quantitiesByItem, transitioningIds, transition } =
    input;
  const { event } = transition;
  const itemIds = [...quantitiesByItem.keys()];
  if (event === "mark_lost" || event === "check_out") {
    const timezone = settingsRead.timezone;
    return planWindowedItemSyncsOn(tx, {
      itemIds,
      quantitiesByItem,
      timezone,
      today: todayDateInTz(timezone),
      transition,
      transitioningIds,
    });
  }
  const [items, activeRows] = await readBatchOn(tx, [
    from(tables.stock_items, { location: {} })
      .where({ id: itemIds })
      .select((item) => ({
        ...pick(item, [...TRANSITION_ITEM_COLS, "sku"]),
        locationId: item.locationId,
        locationPath: item.location.path,
      })),
    activeAllocationsForItemsQuery(itemIds).pick("id", "status", "stockItemId"),
  ]);
  if (event === "return" && expectedLocations.length > 0) {
    const itemsById = byId(items);
    for (const expected of expectedLocations) {
      const item = requiredMapValue(itemsById, expected.stockItemId);
      const drift = returnDestinationConflictOrNull(expected, item);
      if (drift !== null) return errorResult(drift);
    }
  }
  const reserved = new Set(
    activeRows
      .filter(
        (row) => row.status === "reserved" && !transitioningIds.has(row.id),
      )
      .map((row) => row.stockItemId),
  );
  return planOrderSync(items, event === "return" ? "return" : null, reserved);
};
