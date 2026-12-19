import { type TxScope, withTransaction } from "#db/client.ts";
import { readBatchOn, readBatchPrimary } from "#db/read.ts";
import { existsOn, recordsOf } from "#db/record-table.ts";
import { and, equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { SqlStatement } from "#db/sql.ts";
import {
  activeHoldsQuery,
  HOLD_COLUMNS,
  liveHoldRows,
  liveHoldsQuery,
} from "#db/stock/hold-reads.ts";
import { writtenRowOn } from "#db/stock/revision-writes.ts";
import { parseEnabledFeatures } from "#shared/admin-features.ts";
import { requireValue } from "#shared/required-value.ts";
import { logNameActivity } from "#shared/rest/record.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import {
  checkStockHold,
  type HoldRequest,
  holdState,
  type StockHold,
  type StockHoldError,
  type StockHoldFailure,
} from "#shared/stock/holds.ts";
import { STOCK_ITEM_ACTIVITY_NAME } from "#shared/stock/primitives.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";

const table = tables.stock_holds;
const holds = recordsOf(table);
const logItem = logNameActivity(STOCK_ITEM_ACTIVITY_NAME);
const today = () => todayDateInTz(settingsRead.timezone);
const features = from(tables.settings)
  .where({ key: CONFIG_KEYS.ENABLED_FEATURES })
  .pick("value");

/** Check the switch and the command's rows in one round trip under the write lock. */
const warehouseReads = async <const Reads extends readonly SqlStatement[]>(
  tx: TxScope,
  reads: Reads,
) => {
  const [[setting], ...rows] = await readBatchOn(tx, [features, ...reads]);
  const stored = requireValue(setting, "Missing enabled features");
  return parseEnabledFeatures(stored.value).warehouse
    ? okResult(rows)
    : errorResult("warehouse_disabled" as const);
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

type Claim = HoldRequest & { readonly idempotencyKey: string };

/** A review makes no claim. Confirmation reads both facts again under the lock. */
export const reviewStockHold = async (request: HoldRequest) => {
  const day = today();
  const [[item], active] = await readBatchPrimary([
    itemRecords
      .byId(request.stockItemId)
      .pick("revision", "quantity", "status"),
    activeHoldsQuery(day, [request.stockItemId]),
  ]);
  return item
    ? checkStockHold(request, item, active, day)
    : errorResult("item_missing" as const);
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
  const firstDay = today();
  const { stockItemId, idempotencyKey, heldFor, revision } = claim;
  const result = await warehouseReads(tx, [
    from(table)
      .where({ idempotencyKey })
      .pick(...HOLD_COLUMNS, "itemRevision"),
    itemRecords
      .byId(stockItemId)
      .pick("name", "revision", "quantity", "status"),
    activeHoldsQuery(firstDay, [stockItemId]),
  ]);
  if (!result.ok) return result;
  const [[prior], [item], active] = result.value;
  if (prior) return replay(prior, claim);
  if (!item) return errorResult("item_missing");
  const check = checkStockHold(claim, item, active, firstDay);
  if (!check.ok) return check;
  const insert = await holds.insertStatement({
    firstDay,
    heldFor,
    idempotencyKey,
    itemRevision: revision,
    lastDay: parseDateStringOrThrow(claim.lastDay, "last_day"),
    outcome: "open",
    quantity: claim.quantity,
    stockItemId,
  });
  const hold = await writtenRowOn(tx, insert, stockItemId);
  await logItem(item.name, "placed on hold", tx);
  return okResult({ hold, replayed: false });
};

export const createStockHold = (claim: Claim): Promise<ClaimResult> =>
  withTransaction((tx) => placeOn(tx, claim));

export const releaseStockHold = ({
  holdId,
  stockItemId,
  revision,
}: {
  readonly holdId: number;
  readonly stockItemId: number;
  readonly revision: number;
}): Promise<Result<StockHold, Exclude<StockHoldError, "hold_unavailable">>> =>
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
    const release = await holds.updateStatement(
      holdId,
      { outcome: "released", revision: revision + 1 },
      (row) => and(equal(row.revision, revision), equal(row.outcome, "open")),
    );
    const released = await writtenRowOn(tx, release, holdId);
    await logItem(hold.itemName, "released from hold", tx);
    return okResult(released);
  });
