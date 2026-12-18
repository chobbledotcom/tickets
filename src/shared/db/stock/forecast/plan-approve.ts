/** Atomic approval of a reviewed cross-order stock forecast plan. */

import { logActivities } from "#db/activity-log.ts";
import { resultRows, type TxScope, withTransaction } from "#db/client.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { createAllocationsOn } from "#db/stock/allocations/create.ts";
import { allocationsByKeyGlobQuery } from "#db/stock/allocations/guards.ts";
import type { StockAllocation } from "#db/stock/allocations/writes.ts";
import { readForecastSnapshotOn } from "#db/stock/forecast/reads.ts";
import { readWarehouseBatchOn } from "#db/stock/warehouse.ts";
import { byId, fieldById, requiredMapValue, unique } from "#fp";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  type ApprovalRefusal,
  type ApprovalScope,
  approvalActivities,
  approvalScope,
  decidePlanApproval,
  matchesPlanReplay,
  type VerifiedPlan,
} from "#shared/stock/plan/approval.ts";
import type {
  ApproveStockPlanCommand,
  ProposedPick,
} from "#shared/stock/plan/result.ts";
import { datedBookingsOf } from "#shared/stock/plan/verify.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";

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
  const snapshot = await readWarehouseBatchOn(tx, [
    allocationsByKeyGlobQuery(`plan:${command.idempotencyKey}:*`),
  ]);
  if (!snapshot.ok) return snapshot;
  const [priors] = snapshot.value;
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
  scope: ApprovalScope,
  snapshot: Snapshot,
  liveToday: DateString,
): Result<VerifiedPlan, ApproveStockPlanError> => {
  if (
    snapshot.discoveryOverflow ||
    scope.targetIds.some((id) => snapshot.incompleteBookingIds.has(id))
  ) {
    return errorResult({ code: "invalid_plan" });
  }
  return decidePlanApproval(scope, planApprovalInputFrom(snapshot, liveToday));
};

const commitApprovedPlanOn = async (
  tx: TxScope,
  plan: VerifiedPlan,
  items: Snapshot["items"],
): Promise<ApproveStockPlanSuccess> => {
  const { bookings, idempotencyKey, sortedPicks } = plan;
  const itemsById = byId(items);
  const rows = sortedPicks.map((pick) => ({
    idempotencyKey: planPickKey(idempotencyKey, pick),
    item: requiredMapValue(itemsById, pick.stockItemId),
    listingAttendeeId: pick.listingAttendeeId,
    quantity: pick.quantity,
    status: "reserved" as const,
  }));
  const saved = await createAllocationsOn(tx, rows);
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
    const scope = approvalScope(command);
    if (scope === null) return errorResult({ code: "invalid_plan" });

    const liveToday = todayDateInTz(settingsRead.timezone);
    const snapshot = await readForecastSnapshotOn(tx, {
      extraBookingIds: scope.targetIds,
      today: liveToday,
    });
    const validated = validatePlanOn(scope, snapshot, liveToday);
    if (!validated.ok) return validated;
    return okResult(
      await commitApprovedPlanOn(tx, validated.value, snapshot.items),
    );
  });
