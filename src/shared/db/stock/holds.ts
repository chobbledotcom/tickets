/** A hold changes dated capacity, not the stock item's physical state. */
import type * as v from "valibot";
import { withTransaction } from "#db/client.ts";
import { readBatchPrimary } from "#db/read.ts";
import { records } from "#db/record-table.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  activeAllocationsWithWindowsQuery,
  type LiveAllocationItem,
} from "#db/stock/allocations/guards.ts";
import { activeHoldsQuery, HOLD_COLUMNS } from "#db/stock/hold-reads.ts";
import { writtenRowOn } from "#db/stock/tx-writes.ts";
import { readWarehouseBatchOn } from "#db/stock/warehouse.ts";
import { update } from "#db/write.ts";
import { requireValue } from "#shared/required-value.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { peakOverlappingQuantity } from "#shared/stock/allocations/custody-calendar.ts";
import {
  type AllocationDateRow,
  type BookingWindow,
  withBookingWindows,
} from "#shared/stock/allocations/rules.ts";
import type { StockHoldConflictSchema } from "#shared/stock/hold-wire.ts";
import {
  claimsByItem,
  type HoldInterval,
  holdState,
  holdWindow,
  type StockHold,
} from "#shared/stock/holds.ts";
import { isStockItemUsable } from "#shared/stock/machines.ts";
import { revisionIsStale } from "#shared/stock/revision.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";

type HoldAvailability = {
  readonly available: number;
  readonly conflictDay: DateString;
  readonly revision: number;
};

export type StockHoldError =
  | {
      readonly code: Exclude<
        v.InferOutput<typeof StockHoldConflictSchema>["code"],
        "hold_unavailable"
      >;
    }
  | (Pick<HoldAvailability, "available" | "conflictDay"> & {
      readonly code: "hold_unavailable";
    });

type CreateHold = Pick<
  StockHold,
  "stockItemId" | "heldFor" | "quantity" | "lastDay" | "revision"
> & { readonly idempotencyKey: string };

type CreatedHold = { readonly hold: StockHold; readonly replayed: boolean };

type AvailabilityRows = readonly [
  items: readonly Pick<
    LiveAllocationItem,
    "id" | "quantity" | "revision" | "status" | "trackingMode"
  >[],
  orders: readonly AllocationDateRow[],
  holds: readonly HoldInterval[],
];

const availabilityQueries = (
  stockItemId: number,
  window: NonNullable<BookingWindow>,
) => {
  const ids = [stockItemId];
  return [
    records.stock_items
      .byId(stockItemId)
      .pick("id", "revision", "quantity", "status", "trackingMode"),
    activeAllocationsWithWindowsQuery(ids, {
      maxEndExclusive: window.endDay,
      minStart: window.startDay,
    }),
    activeHoldsQuery(window.startDay, ids),
  ] as const;
};

/** Review and save use the lowest free quantity over the entire hold. */
const availabilityOf = (
  window: NonNullable<BookingWindow>,
  timezone: string,
  [items, orders, holds]: AvailabilityRows,
): Result<HoldAvailability, { code: "item_missing" }> => {
  const [item] = items;
  if (!item) return errorResult({ code: "item_missing" });
  if (!isStockItemUsable(item)) {
    return okResult({
      available: 0,
      conflictDay: window.startDay,
      revision: item.revision,
    });
  }
  const claims = claimsByItem(
    items,
    withBookingWindows(orders, timezone),
    holds,
  );
  const { peak, conflictDay } = peakOverlappingQuantity(
    claims.get(item.id) ?? [],
    window,
    window.startDay,
  );
  return okResult({
    available: Math.max(0, item.quantity - peak),
    conflictDay: requireValue(conflictDay, "A hold must have a first day"),
    revision: item.revision,
  });
};

export const readHoldAvailability = async (
  hold: HoldInterval,
  timezone: string,
) => {
  const window = holdWindow(hold);
  const rows = await readBatchPrimary(
    availabilityQueries(hold.stockItemId, window),
  );
  return availabilityOf(window, timezone, rows);
};

/** Compare only the original request. A retry does not change the first day. */
const replayHold = (
  input: CreateHold,
  hold: StockHold,
): Result<CreatedHold, StockHoldError> => {
  if (
    input.stockItemId !== hold.stockItemId ||
    input.heldFor !== hold.heldFor ||
    input.quantity !== hold.quantity ||
    input.lastDay !== hold.lastDay
  ) {
    return errorResult({ code: "idempotency_conflict" });
  }
  return okResult({ hold, replayed: true });
};

export const createStockHold = (
  input: CreateHold,
): Promise<Result<CreatedHold, StockHoldError>> =>
  withTransaction(async (tx): Promise<Result<CreatedHold, StockHoldError>> => {
    const timezone = settingsRead.timezone;
    const firstDay = todayDateInTz(timezone);
    const {
      stockItemId,
      heldFor,
      quantity,
      lastDay,
      idempotencyKey,
      revision,
    } = input;
    const interval = { firstDay, lastDay, quantity, stockItemId };
    const window = holdWindow(interval);
    const priorHold = from(tables.stock_holds)
      .where({ idempotencyKey })
      .pick(...HOLD_COLUMNS);
    const snapshot = await readWarehouseBatchOn(tx, [
      priorHold,
      ...availabilityQueries(stockItemId, window),
    ]);
    if (!snapshot.ok) return snapshot;
    const [[prior], ...rows] = snapshot.value;
    if (prior) return replayHold(input, prior);
    if (lastDay < firstDay) return errorResult({ code: "hold_invalid" });
    const check = availabilityOf(window, timezone, rows);
    if (!check.ok) return check;
    if (revisionIsStale(check.value, revision))
      return errorResult({ code: "stale" });
    const { available, conflictDay } = check.value;
    if (quantity > available) {
      return errorResult({ available, code: "hold_unavailable", conflictDay });
    }
    const current = from(tables.stock_items).where({
      id: stockItemId,
      revision,
    });
    const insert = await records.stock_holds.insertStatement(
      { ...interval, heldFor, idempotencyKey, outcome: "open" },
      { when: current.exists() },
    );
    const hold = await writtenRowOn(tx, insert, stockItemId);
    return okResult({ hold, replayed: false });
  });

/** The transaction must first establish that the hold is live on the site day. */
const closeHold = (id: number, revision: number, allocationId: number | null) =>
  update(tables.stock_holds, {
    allocationId,
    outcome: allocationId === null ? "released" : "transferred",
    revision: revision + 1,
  }).where({ id, outcome: "open", revision });

export const transferHoldStatement = (
  holdId: number,
  revision: number,
  allocationId: number,
) => closeHold(holdId, revision, allocationId).returning("id");

export const releaseStockHold = (input: {
  readonly stockItemId: number;
  readonly holdId: number;
  readonly revision: number;
}): Promise<Result<StockHold, StockHoldError>> =>
  withTransaction(async (tx): Promise<Result<StockHold, StockHoldError>> => {
    const today = todayDateInTz(settingsRead.timezone);
    const { stockItemId, holdId, revision } = input;
    const target = from(tables.stock_holds)
      .where({ id: holdId, stockItemId })
      .pick("revision", "lastDay", "outcome");
    const snapshot = await readWarehouseBatchOn(tx, [target]);
    if (!snapshot.ok) return snapshot;
    const [[hold]] = snapshot.value;
    if (
      !hold ||
      revisionIsStale(hold, revision) ||
      holdState(hold, today) !== "open"
    ) {
      return errorResult({ code: "stale" });
    }
    const release = closeHold(holdId, revision, null).returning(
      ...HOLD_COLUMNS,
    );
    return okResult(await writtenRowOn(tx, release, holdId));
  });
