/** Atomic approval of a reviewed cross-order stock forecast plan. */

import { logActivity } from "#db/activity-log.ts";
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
import { toStockBooking } from "#db/stock/forecast/catalog-reads.ts";
import { readForecastSnapshotOn } from "#db/stock/forecast/reads.ts";
import {
  movementStatementsFor,
  type PlaintextStockItemWrite,
  plaintextStockItemEntries,
  unitStatusWrite,
  writtenBatchOn,
} from "#db/stock/tx-writes.ts";
import { byId, fieldById, mapNotNullish, requiredMapValue, unique } from "#fp";
import { addDays } from "#shared/dates.ts";
import { nowIso } from "#shared/now.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  KitQuantityOverflow,
  readKitQuantity,
} from "#shared/stock/kit-rollup.ts";
import {
  analyzeBookingsInContext,
  connectedComponentsOf,
  createPlannerContext,
} from "#shared/stock/plan/groups.ts";
import {
  type ApproveStockPlanCommand,
  type PlanChangeDiff,
  type ProposedPick,
  sortProposedPicks,
} from "#shared/stock/plan/result.ts";
import {
  buildGroupReviewFacts,
  canonicalPicksEqual,
  diffPlanReviewFacts,
} from "#shared/stock/plan/review.ts";
import {
  datedBookingsOf,
  groupByBooking,
  indexByBookingId,
  type PlanAllocation,
  type PlanBooking,
  type PlanSnapshotInput,
  verifyGroupPlan,
} from "#shared/stock/plan/verify.ts";
import { UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";

const allocTable = tables.stock_allocations;
const allocRecords = recordsOf(allocTable);

export type ApproveStockPlanError =
  | { readonly code: "idempotency_conflict" }
  | { readonly code: "invalid_plan" }
  | { readonly code: "warehouse_disabled" }
  | {
      readonly code: "plan_changed";
      readonly diffs: readonly PlanChangeDiff[];
    };

/** @unread-fields external-output: serialized by wireApproveStockPlan. */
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
  const priorPicks: readonly ProposedPick[] = priors.map((row) => ({
    listingAttendeeId: row.listingAttendeeId,
    quantity: row.quantity,
    stockItemId: row.stockItemId,
  }));
  return canonicalPicksEqual(priorPicks, command.picks)
    ? okResult({ allocations: priors, replayed: true })
    : errorResult({ code: "idempotency_conflict" });
};

const reviewSpanOf = (
  command: ApproveStockPlanCommand,
): { readonly from: DateString; readonly to: DateString } => {
  const starts = command.review.bookings
    .map((b) => b.window.startDay)
    .toSorted();
  const ends = command.review.bookings
    .map((b) => addDays(b.window.endDay, -1))
    .toSorted();
  return {
    from: firstOf(starts, "Plan review missing start day")[0],
    to: requireValue(ends.at(-1), "Plan review missing end day"),
  };
};

/** Rebuild the live affected booking set including any newly arrived competing
 *  dated orders overlapping the reviewed group. */
const rebuildLiveGroupBookings = (
  input: PlanSnapshotInput & { readonly commandBookingIds: readonly number[] },
): readonly PlanBooking[] => {
  const targetIds = new Set(input.commandBookingIds);
  const ctx = createPlannerContext(input, 1);
  const analyzed = analyzeBookingsInContext(ctx, input.bookings).filter(
    (row) => row.hasOutstanding || targetIds.has(row.booking.listingAttendeeId),
  );
  const expandedIds = new Set(
    connectedComponentsOf(analyzed)
      .filter((comp) =>
        comp.some((row) => targetIds.has(row.booking.listingAttendeeId)),
      )
      .flatMap((comp) => comp.map((row) => row.booking.listingAttendeeId)),
  );
  const finalIds = new Set([...targetIds, ...expandedIds]);
  return input.bookings
    .filter((booking) => finalIds.has(booking.listingAttendeeId))
    .toSorted((a, b) => a.listingAttendeeId - b.listingAttendeeId);
};

type Snapshot = Awaited<ReturnType<typeof readForecastSnapshotOn>>;

const validatePlanOn = (
  command: ApproveStockPlanCommand,
  snapshot: Snapshot,
  timezone: string,
  liveToday: DateString,
): Result<readonly PlanBooking[], ApproveStockPlanError> => {
  const { rows, ...stock } = snapshot;
  const allBookings = rows.map((row) => toStockBooking(row, timezone));
  const bookingById = indexByBookingId(allBookings);
  const liveAllocations: readonly PlanAllocation[] = stock.allocations.map(
    (row) => ({
      ...row,
      window: requiredMapValue(bookingById, row.listingAttendeeId).window,
    }),
  );
  const allDatedBookings = datedBookingsOf(allBookings);
  const checked = readKitQuantity(() => {
    const rebuilt = rebuildLiveGroupBookings({
      allocations: liveAllocations,
      bookings: allDatedBookings,
      catalog: stock,
      commandBookingIds: command.bookingIds,
      today: liveToday,
    });
    const liveReview = buildGroupReviewFacts({
      allocations: liveAllocations,
      bookings: rebuilt,
      catalog: stock,
      today: liveToday,
    });
    const diffs = diffPlanReviewFacts(
      command.review,
      liveReview,
      fieldById("sku")(stock.items),
    );
    if (diffs.length > 0) {
      return errorResult<ApproveStockPlanError>({
        code: "plan_changed",
        diffs,
      });
    }
    const targetBookings = mapNotNullish((id: number) => {
      const b = bookingById.get(id);
      return b === undefined || b.window === null
        ? null
        : { ...b, window: b.window };
    })(command.bookingIds);
    if (targetBookings.length !== command.bookingIds.length) {
      return errorResult<ApproveStockPlanError>({ code: "invalid_plan" });
    }
    const verified = verifyGroupPlan({
      allocations: liveAllocations,
      bookings: targetBookings,
      catalog: stock,
      picks: command.picks,
      today: liveToday,
    });
    return verified.ok
      ? okResult(targetBookings)
      : errorResult<ApproveStockPlanError>({ code: "invalid_plan" });
  });
  return checked instanceof KitQuantityOverflow
    ? errorResult({ code: "invalid_plan" })
    : checked;
};

const commitApprovedPlanOn = async (
  tx: TxScope,
  command: ApproveStockPlanCommand,
  items: Snapshot["items"],
  targetBookings: readonly PlanBooking[],
): Promise<ApproveStockPlanSuccess> => {
  const sortedPicks = sortProposedPicks(command.picks);
  const now = nowIso();
  const saved = await writtenBatchOn(
    tx,
    await Promise.all(
      sortedPicks.map(async (pick) => ({
        id: pick.stockItemId,
        statement: await allocRecords.insertStatement({
          created: now,
          idempotencyKey: planPickKey(command.idempotencyKey, pick),
          initialStatus: "reserved",
          listingAttendeeId: pick.listingAttendeeId,
          quantity: pick.quantity,
          revision: 1,
          status: "reserved",
          stockItemId: pick.stockItemId,
          updatedAt: now,
        }),
      })),
    ),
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
  if (itemWrites.length > 0) {
    await writtenBatchOn(
      tx,
      plaintextStockItemEntries(itemWrites),
      movementStatementsFor(itemWrites, now),
    );
  }
  const listingNames = fieldById("name")(
    resultRows(
      await tx.execute(
        from(tables.listings)
          .where({ id: unique(targetBookings.map((b) => b.listingId)) })
          .pick("id", "name"),
      ),
    ),
  );
  const bookingsById = indexByBookingId(targetBookings);
  const picksByBooking = groupByBooking(sortedPicks);
  for (const [bookingId, picks] of picksByBooking) {
    const booking = requiredMapValue(bookingsById, bookingId);
    const listingName = requiredMapValue(listingNames, booking.listingId);
    await logActivity(
      `Approved warehouse plan (${picks.length} items) on '${listingName}'`,
      booking.listingId,
      booking.attendeeId,
      tx,
    );
  }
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

    const timezone = settingsRead.timezone;
    const liveToday = todayDateInTz(timezone);
    const span = reviewSpanOf(command);
    const snapshot = await readForecastSnapshotOn(tx, {
      extraBookingIds: command.bookingIds,
      from: span.from,
      to: span.to,
    });
    const validated = validatePlanOn(command, snapshot, timezone, liveToday);
    if (!validated.ok) return validated;
    return okResult(
      await commitApprovedPlanOn(tx, command, snapshot.items, validated.value),
    );
  });
