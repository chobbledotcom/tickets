/** Atomic approval of a reviewed cross-order stock forecast plan. */

import { logActivities } from "#db/activity-log.ts";
import {
  enabledFeaturesSettingQuery,
  isWarehouseEnabledFromRows,
} from "#db/admin-features.ts";
import { resultRows, type TxScope, withTransaction } from "#db/client.ts";
import { readBatchOn } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { allocationsByKeyGlobQuery } from "#db/stock/allocations/guards.ts";
import type { StockAllocation } from "#db/stock/allocations/writes.ts";
import { readForecastSnapshotOn } from "#db/stock/forecast/reads.ts";
import {
  movementStatementsFor,
  type PlaintextStockItemWrite,
  plaintextStockItemEntries,
  unitStatusWrite,
  writtenBatchOn,
} from "#db/stock/tx-writes.ts";
import { byId, fieldById, mapNotNullish, requiredMapValue, unique } from "#fp";
import { nowIso } from "#shared/now.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  type ApprovalRefusal,
  approvalActivities,
  approvalTargetIds,
  decidePlanApproval,
  matchesPlanReplay,
  type VerifiedPlan,
} from "#shared/stock/plan/approval.ts";
import type {
  ApproveStockPlanCommand,
  ProposedPick,
} from "#shared/stock/plan/result.ts";
import { datedBookingsOf } from "#shared/stock/plan/verify.ts";
import { UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";

const allocTable = tables.stock_allocations;
const allocRecords = recordsOf(allocTable);

type ApproveStockPlanError =
  | ApprovalRefusal
  | { readonly code: "idempotency_conflict" }
  | { readonly code: "warehouse_disabled" };

export type ApproveStockPlanSuccess = {
  readonly allocations: readonly StockAllocation[];
  readonly replayed: boolean;
};

const planPickKey = (
  idempotencyKey: string,
  pick: Pick<ProposedPick, "listingAttendeeId" | "stockItemId">,
): string =>
  `plan:${idempotencyKey}:${pick.listingAttendeeId}:${pick.stockItemId}`;

const checkAuthorityAndReplayOn = async (
  tx: TxScope,
  command: ApproveStockPlanCommand,
): Promise<Result<ApproveStockPlanSuccess, ApproveStockPlanError> | null> => {
  const [featureRows, priors] = await readBatchOn(tx, [
    enabledFeaturesSettingQuery(),
    allocationsByKeyGlobQuery(`plan:${command.idempotencyKey}:*`),
  ]);
  if (!isWarehouseEnabledFromRows(featureRows)) {
    return errorResult({ code: "warehouse_disabled" });
  }
  if (priors.length === 0) return null;
  return matchesPlanReplay(command, priors)
    ? okResult({ allocations: priors, replayed: true })
    : errorResult({ code: "idempotency_conflict" });
};

type Snapshot = Awaited<ReturnType<typeof readForecastSnapshotOn>>;

/** Build the pure plan-approval input from a live forecast snapshot. */
export const planApprovalInputFrom = (
  snapshot: Snapshot,
  today: DateString,
) => ({
  allocations: snapshot.allocations,
  bookings: datedBookingsOf(snapshot.bookings).filter((row) =>
    snapshot.planningBookingIds.has(row.listingAttendeeId),
  ),
  catalog: snapshot,
  today,
});

const validatePlanOn = (
  command: ApproveStockPlanCommand,
  snapshot: Snapshot,
  liveToday: DateString,
): Result<VerifiedPlan, ApproveStockPlanError> => {
  if (
    snapshot.discoveryOverflow ||
    command.bookingIds.some((id) => snapshot.incompleteBookingIds.has(id))
  ) {
    return errorResult({ code: "invalid_plan" });
  }
  return decidePlanApproval(
    command,
    planApprovalInputFrom(snapshot, liveToday),
  );
};

const commitApprovedPlanOn = async (
  tx: TxScope,
  plan: VerifiedPlan,
  items: Snapshot["items"],
): Promise<ApproveStockPlanSuccess> => {
  const { bookings, idempotencyKey, sortedPicks } = plan;
  const now = nowIso();
  const allocEntries = await Promise.all(
    sortedPicks.map(async (pick) => ({
      id: pick.stockItemId,
      statement: await allocRecords.insertStatement({
        created: now,
        idempotencyKey: planPickKey(idempotencyKey, pick),
        initialStatus: "reserved",
        listingAttendeeId: pick.listingAttendeeId,
        quantity: pick.quantity,
        revision: 1,
        status: "reserved",
        stockItemId: pick.stockItemId,
        updatedAt: now,
      }),
    })),
  );
  const itemsById = byId(items);
  const itemWrites: PlaintextStockItemWrite[] = mapNotNullish(
    (itemId: number) => {
      const item = requiredMapValue(itemsById, itemId);
      return item.trackingMode === UNIT_TRACKING_MODE &&
        item.status === "available"
        ? unitStatusWrite(item, "reserved")
        : null;
    },
  )(unique(sortedPicks.map((p) => p.stockItemId)));
  const saved = await writtenBatchOn(
    tx,
    allocEntries,
    movementStatementsFor(itemWrites, now),
    plaintextStockItemEntries(itemWrites),
  );
  const listingNames = fieldById("name")(
    resultRows(
      await tx.execute(
        from(tables.listings)
          .where({ id: unique(bookings.map((b) => b.listingId)) })
          .pick("id", "name"),
      ),
    ),
  );
  await logActivities(approvalActivities(plan, listingNames), tx);
  return { allocations: saved, replayed: false };
};

/** Recheck permissions (enforced by caller), replay, live reviewed facts, and
 *  shared feasibility inside one transaction, then reserve every pick or none. */
export const approveStockPlan = (
  command: ApproveStockPlanCommand,
): Promise<Result<ApproveStockPlanSuccess, ApproveStockPlanError>> =>
  withTransaction(async (tx) => {
    const early = await checkAuthorityAndReplayOn(tx, command);
    if (early !== null) return early;
    const targetIds = approvalTargetIds(command);
    if (targetIds === null) return errorResult({ code: "invalid_plan" });

    const liveToday = todayDateInTz(settingsRead.timezone);
    const snapshot = await readForecastSnapshotOn(tx, {
      extraBookingIds: targetIds,
      today: liveToday,
    });
    const validated = validatePlanOn(command, snapshot, liveToday);
    if (!validated.ok) return validated;
    return okResult(
      await commitApprovedPlanOn(tx, validated.value, snapshot.items),
    );
  });
