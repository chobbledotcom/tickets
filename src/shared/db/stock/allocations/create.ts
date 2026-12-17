/** Save validated assignments on the transaction that checked their capacity. */

import type { TxScope } from "#db/client.ts";
import { recordsOf } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import type { LiveAllocationItem } from "#db/stock/allocations/guards.ts";
import {
  movementStatementsFor,
  orderStatusWrites,
  plaintextStockItemEntries,
  writtenBatchOn,
} from "#db/stock/tx-writes.ts";
import { mapParallel, uniqueBy } from "#fp";
import { nowIso } from "#shared/now.ts";
import type { AllocationCoreFields } from "#shared/stock/allocations/rules.ts";
import type { AllocationCreateStatus } from "#shared/stock/machines.ts";

const allocations = recordsOf(tables.stock_allocations);

type NewAllocation = Omit<
  AllocationCoreFields<AllocationCreateStatus>,
  "stockItemId"
> & {
  readonly idempotencyKey: string | null;
  readonly item: LiveAllocationItem;
};

/** One reservation per order line, but only one status change per item. */
export const createAllocationsOn = async (
  tx: TxScope,
  rows: readonly NewAllocation[],
  now = nowIso(),
) => {
  const entries = await mapParallel(async (row: NewAllocation) => ({
    id: row.item.id,
    statement: await allocations.insertStatement({
      created: now,
      idempotencyKey: row.idempotencyKey,
      initialStatus: row.status,
      listingAttendeeId: row.listingAttendeeId,
      quantity: row.quantity,
      revision: 1,
      status: row.status,
      stockItemId: row.item.id,
      updatedAt: now,
    }),
  }))(rows);
  const distinctItems = uniqueBy((row: NewAllocation) => row.item.id)(rows);
  const changes = distinctItems.flatMap(({ item, status }) =>
    orderStatusWrites(
      item,
      status === "checked_out" ? "check_out" : null,
      status === "reserved",
    ),
  );
  return writtenBatchOn(
    tx,
    entries,
    movementStatementsFor(changes, now),
    plaintextStockItemEntries(changes),
  );
};
