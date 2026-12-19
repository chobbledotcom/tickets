/** A hold changes dated capacity, not the stock item's physical state. */
import { type TxScope, withTransaction } from "#db/client.ts";
import { readBatchPrimary } from "#db/read.ts";
import { existsOn, recordsOf } from "#db/record-table.ts";
import { and, equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { SqlStatement } from "#db/sql.ts";
import {
  activeAllocationsWithWindowsQuery,
  type LiveAllocationItem,
} from "#db/stock/allocations/guards.ts";
import {
  activeHoldRowsQuery,
  HOLD_COLUMNS,
  liveHoldRows,
  liveHoldsQuery,
} from "#db/stock/hold-reads.ts";
import { writtenRowOn } from "#db/stock/revision-writes.ts";
import { readWarehouseBatchOn } from "#db/stock/warehouse.ts";
import { update } from "#db/write.ts";
import { requireValue } from "#shared/required-value.ts";
import { logNameActivity } from "#shared/rest/record.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { peakOverlappingQuantity } from "#shared/stock/allocations/custody-calendar.ts";
import {
  type AllocationDateRow,
  type BookingWindow,
  withBookingWindows,
} from "#shared/stock/allocations/rules.ts";
import {
  claimsByItem,
  type HoldInterval,
  type HoldRequest,
  holdState,
  holdWindow,
  type StockHold,
  type StockHoldFailure,
} from "#shared/stock/holds.ts";
import { isStockItemUsable } from "#shared/stock/machines.ts";
import { STOCK_ITEM_ACTIVITY_NAME } from "#shared/stock/primitives.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import {
  type DateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";

const table = tables.stock_holds;
const holdRecords = recordsOf(table);
const logItem = logNameActivity(STOCK_ITEM_ACTIVITY_NAME);
const today = () => todayDateInTz(settingsRead.timezone);

/** Check the switch and the command's rows in one round trip under the write lock. */
const warehouseReads = async <const Reads extends readonly SqlStatement[]>(
  tx: TxScope,
  reads: Reads,
) => {
  const result = await readWarehouseBatchOn(tx, reads);
  return result.ok ? result : errorResult("warehouse_disabled" as const);
};

export const hasLiveHold = (tx: TxScope, itemId: number) =>
  existsOn(tx, liveHoldRows(today(), [itemId]));

const itemRecords = recordsOf(tables.stock_items);

/** A missing item has no hold list. */
export const getStockItemHolds = async (itemId: number) => {
  const [exists, live] = await readBatchPrimary([
    itemRecords.byId(itemId).probe(),
    liveHoldsQuery(today(), [itemId]),
  ]);
  return exists.length === 0 ? null : live;
};

type HoldItem = Pick<
  LiveAllocationItem,
  "id" | "name" | "quantity" | "revision" | "status" | "trackingMode"
>;

type HoldAvailability = {
  readonly available: number;
  readonly conflictDay: DateString;
  readonly revision: number;
};

type AvailabilityRows = readonly [
  items: readonly HoldItem[],
  orders: readonly AllocationDateRow[],
  holds: readonly HoldInterval[],
];

const availabilityQueries = (
  stockItemId: number,
  window: NonNullable<BookingWindow>,
) => {
  const ids = [stockItemId];
  return [
    itemRecords
      .byId(stockItemId)
      .pick("id", "name", "revision", "quantity", "status", "trackingMode"),
    activeAllocationsWithWindowsQuery(ids, {
      maxEndExclusive: window.endDay,
      minStart: window.startDay,
    }),
    activeHoldRowsQuery(window.startDay, ids),
  ] as const;
};

/** Review and save use the lowest free quantity over the entire hold. */
const availabilityOf = (
  window: NonNullable<BookingWindow>,
  timezone: string,
  [items, orders, holds]: AvailabilityRows,
): Result<HoldAvailability, "item_missing"> => {
  const [item] = items;
  if (!item) return errorResult("item_missing");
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

const checkedAvailability = (
  window: NonNullable<BookingWindow>,
  timezone: string,
  rows: AvailabilityRows,
  revision: number,
): Result<HoldAvailability, StockHoldFailure> => {
  const check = availabilityOf(window, timezone, rows);
  if (!check.ok) return check;
  return check.value.revision !== revision ? errorResult("stale") : check;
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

type Claim = HoldRequest & { readonly idempotencyKey: string };

/** A review makes no claim. Confirmation reads both facts again under the lock. */
export const reviewStockHold = async (request: HoldRequest) => {
  const timezone = settingsRead.timezone;
  const day = today();
  const lastDay = parseDateStringOrThrow(request.lastDay, "last_day");
  if (lastDay < day) return errorResult("hold_invalid" as const);
  const window = holdWindow({
    firstDay: day,
    lastDay,
    quantity: request.quantity,
    stockItemId: request.stockItemId,
  });
  const rows = await readBatchPrimary(
    availabilityQueries(request.stockItemId, window),
  );
  const check = checkedAvailability(window, timezone, rows, request.revision);
  if (!check.ok) return check;
  if (request.quantity > check.value.available) {
    const { available, conflictDay } = check.value;
    return errorResult({
      available,
      code: "hold_unavailable" as const,
      conflictDay,
    });
  }
  return okResult(check.value);
};

/** Compare the original request, not the item's current revision or today's date. */
const replay = (
  prior: StockHold & { itemRevision: number },
  claim: Claim,
): ClaimResult =>
  prior.stockItemId === claim.stockItemId &&
  prior.itemRevision === claim.revision &&
  prior.heldFor === claim.heldFor &&
  prior.quantity === claim.quantity &&
  prior.lastDay === claim.lastDay
    ? okResult({ hold: prior, replayed: true })
    : errorResult("idempotency_conflict");

type ClaimResult = Result<
  { hold: StockHold; replayed: boolean },
  StockHoldFailure
>;

const placeOn = async (tx: TxScope, claim: Claim): Promise<ClaimResult> => {
  const timezone = settingsRead.timezone;
  const firstDay = todayDateInTz(timezone);
  const { stockItemId, idempotencyKey, heldFor, revision } = claim;
  const lastDay = parseDateStringOrThrow(claim.lastDay, "last_day");
  const window = holdWindow({
    firstDay,
    lastDay,
    quantity: claim.quantity,
    stockItemId,
  });
  const result = await warehouseReads(tx, [
    from(table)
      .where({ idempotencyKey })
      .pick(...HOLD_COLUMNS, "itemRevision"),
    ...availabilityQueries(stockItemId, window),
  ]);
  if (!result.ok) return result;
  const [[prior], items, orders, holds] = result.value;
  if (prior) return replay(prior, claim);
  if (lastDay < firstDay) return errorResult("hold_invalid");
  const check = checkedAvailability(
    window,
    timezone,
    [items, orders, holds],
    revision,
  );
  if (!check.ok) return check;
  const { available, conflictDay } = check.value;
  if (claim.quantity > available) {
    return errorResult({ available, code: "hold_unavailable", conflictDay });
  }
  const [item] = items;
  const itemName = requireValue(item, `Missing stock item ${stockItemId}`).name;
  const insert = await holdRecords.insertStatement({
    firstDay,
    heldFor,
    idempotencyKey,
    itemRevision: revision,
    lastDay,
    outcome: "open",
    quantity: claim.quantity,
    stockItemId,
  });
  const hold = await writtenRowOn(tx, insert, stockItemId);
  await logItem(itemName, "placed on hold", tx);
  return okResult({ hold, replayed: false });
};

export const createStockHold = (claim: Claim): Promise<ClaimResult> =>
  withTransaction((tx) => placeOn(tx, claim));

/** Close an open hold with a live revision, either released or transferred. */
const closeHold = (
  holdId: number,
  revision: number,
  allocationId: number | null,
) =>
  update(
    table,
    allocationId === null
      ? { outcome: "released" as const, revision: revision + 1 }
      : {
          allocationId,
          outcome: "transferred" as const,
          revision: revision + 1,
        },
  ).where({ id: holdId, outcome: "open", revision });

export const transferHoldStatement = (
  holdId: number,
  revision: number,
  allocationId: number,
) => closeHold(holdId, revision, allocationId).returning("id");

export const releaseStockHold = ({
  holdId,
  stockItemId,
  revision,
}: {
  readonly holdId: number;
  readonly stockItemId: number;
  readonly revision: number;
}): Promise<
  Result<
    StockHold,
    Exclude<StockHoldFailure, { readonly code: "hold_unavailable" }>
  >
> =>
  withTransaction(async (tx) => {
    const result = await warehouseReads(tx, [
      from(table, { stockItem: {} })
        .where({ id: holdId })
        .select((row) => ({
          itemName: row.stockItem.name,
          lastDay: row.lastDay,
          outcome: row.outcome,
          revision: row.revision,
          stockItemId: row.stockItemId,
        })),
    ]);
    if (!result.ok) return result;
    const [[hold]] = result.value;
    if (!hold) return errorResult("hold_missing");
    if (
      hold.stockItemId !== stockItemId ||
      hold.revision !== revision ||
      holdState(hold, today()) !== "open"
    )
      return errorResult("stale");
    const released = await writtenRowOn(
      tx,
      await holdRecords.updateStatement(
        holdId,
        { outcome: "released", revision: revision + 1 },
        (row) => and(equal(row.revision, revision), equal(row.outcome, "open")),
      ),
      holdId,
    );
    await logItem(hold.itemName, "released from hold", tx);
    return okResult(released);
  });
