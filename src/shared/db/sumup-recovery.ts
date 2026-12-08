/**
 * The queue of staged SumUp checkouts waiting to be polled, and the fenced
 * write that advances each row. An answer moves its state. A failure moves
 * only its clock.
 *
 * The machine declaration in `shared/payment/sumup-recovery-machine-spec.ts`
 * defines which rows are due, where events move them, and what each write
 * matches. This module holds only the SQL that carries it out.
 */

import { queryAll, queryBatch, resultRows } from "#db/client.ts";
import { SCAN_LIMIT } from "#db/schema-anomaly-scan.ts";
import { type SqlStatement, sql, sqlList } from "#db/sql.ts";
import { changeSumupCheckouts } from "#db/sumup-checkouts.ts";
import {
  parseSumupRecoveryState,
  RECOVERY_CHECKABLE_NODES,
  RECOVERY_UNANSWERED_NODES,
  RECOVERY_UNANSWERED_WHEN_OLD_NODES,
  type RecoveryEventId,
  recoveryMoveTo,
  recoveryNodeOf,
  type SumupRecoveryState,
} from "#payment/sumup-recovery-machine-spec.ts";
import {
  SUMUP_RECHECK_MS,
  SUMUP_RECOVERY_BATCH,
  SUMUP_UNANSWERED_AFTER_MS,
} from "#shared/limits.ts";
import { isoAfter, isoBefore, nowIso } from "#shared/now.ts";
import { requireValue } from "#shared/required-value.ts";

/** One checkout the recovery task is about to ask SumUp about. The metadata
 * stays sealed: this is the queue, not the opening of a row. */
export type DueSumupCheckout = {
  readonly checkedAt: string;
  /** The row's own index — the primary key, so a write can never name two
   * rows even if the provider reused a checkout id. */
  readonly referenceIndex: string;
  readonly state: SumupRecoveryState;
  readonly sumupId: string;
};

/**
 * The oldest due checkouts, newest last so a repeatedly failing row cannot
 * block the queue. Each attempt moves its check time forward. That places it
 * behind rows that became due meanwhile.
 */
export const getDueSumupCheckouts = async (): Promise<DueSumupCheckout[]> => {
  const rows = await queryAll<{
    next_check_at: string;
    reference_index: string;
    recovery_state: string;
    sumup_id: string;
  }>(
    sql`SELECT reference_index, sumup_id, recovery_state, next_check_at
       FROM sumup_checkouts
      WHERE recovery_state IN (${sqlList(RECOVERY_CHECKABLE_NODES)})
        AND next_check_at IS NOT NULL
        AND next_check_at <= ${nowIso()}
      ORDER BY next_check_at
      LIMIT ${SUMUP_RECOVERY_BATCH}`,
  );
  // Reading the stored word back through the machine turns an unexpected row
  // state into a raised error rather than work.
  return rows.map((row) => ({
    checkedAt: row.next_check_at,
    referenceIndex: row.reference_index,
    state: recoveryNodeOf({
      recoveryState: parseSumupRecoveryState(row.recovery_state),
      sumupId: row.sumup_id,
    }),
    sumupId: row.sumup_id,
  }));
};

/** Move a row to a new state and check time only when it still matches what
 * was read. The write filters by index, state, and check time. Two runners
 * reading one row cannot both succeed, because the loser matches no row. */
const moveSumupRecoveryRow = (
  checkout: DueSumupCheckout,
  recoveryState: SumupRecoveryState,
  nextCheckAt: string | null,
): Promise<number> =>
  changeSumupCheckouts(
    { nextCheckAt: nextCheckAt, recoveryState: recoveryState },
    {
      nextCheckAt: checkout.checkedAt,
      recoveryState: checkout.state,
      referenceIndex: checkout.referenceIndex,
    },
  );

/**
 * Move one row on by the event its check amounted to.
 *
 * The row keeps a next check time while its state stays on the checkable
 * list. Both the queue and the live check read that list. States off the list
 * get no next check. Nothing polls them again, and pruning can delete them
 * once they are old enough.
 */
export const applySumupRecoveryEvent = async (
  checkout: DueSumupCheckout,
  event: RecoveryEventId,
): Promise<boolean> => {
  const to = recoveryMoveTo(checkout.state, event);
  const checkable = RECOVERY_CHECKABLE_NODES.includes(to);
  return (
    (await moveSumupRecoveryRow(
      checkout,
      to,
      checkable ? isoAfter(SUMUP_RECHECK_MS) : null,
    )) === 1
  );
};

/**
 * Push one row's next check further out without changing its state. A failed
 * check gave no answer, so only the clock moves. Otherwise a failing row
 * holds the front of the queue forever.
 */
export const delaySumupRecoveryCheck = async (
  checkout: DueSumupCheckout,
): Promise<void> => {
  await moveSumupRecoveryRow(
    checkout,
    checkout.state,
    isoAfter(SUMUP_RECHECK_MS),
  );
};

/** One checkout the operator must hear about, oldest first. */
export type UnansweredSumupRow = {
  readonly createdAt: string;
  readonly referenceIndex: string;
  readonly state: SumupRecoveryState;
};

/** Every checkout that can hold money nobody answered for: the whole count,
 * and a bounded oldest-first sample of the rows. */
export type UnansweredSumupMoney = {
  readonly rows: readonly UnansweredSumupRow[];
  readonly total: number;
};

/** The listed states come from the machine declaration: `owed` rows always,
 * `waiting` rows once they are old. `created_at` is the clock on purpose. The
 * check time moves forward after each attempt, so stalled rows or stopped
 * tasks never look overdue by it. */
const unansweredWhere = (): SqlStatement =>
  sql`(recovery_state IN (${sqlList(RECOVERY_UNANSWERED_NODES)})
    OR (recovery_state IN (${sqlList(RECOVERY_UNANSWERED_WHEN_OLD_NODES)})
        AND created_at < ${isoBefore(SUMUP_UNANSWERED_AFTER_MS)}))`;

interface UnansweredCountRow {
  readonly total: number;
}

interface UnansweredListRow {
  readonly created_at: string;
  readonly recovery_state: string;
  readonly reference_index: string;
}

/**
 * Count and sample the checkouts nobody answered for, for the system map.
 * Bounded: the count is exact, and the rows stop at the shared listing limit
 * so one bad week cannot make the page unreadable.
 */
export const listUnansweredSumupMoney =
  async (): Promise<UnansweredSumupMoney> => {
    const unanswered = unansweredWhere();
    const [countResult, listResult] = await queryBatch([
      sql`SELECT COUNT(*) AS total FROM sumup_checkouts
         WHERE ${unanswered}`,
      sql`SELECT reference_index, recovery_state, created_at
          FROM sumup_checkouts
         WHERE ${unanswered}
         ORDER BY created_at
         LIMIT ${SCAN_LIMIT}`,
    ]);
    const counted = requireValue(
      countResult,
      "The unanswered SumUp count returned no result",
    );
    const total = requireValue(
      resultRows<UnansweredCountRow>(counted)[0],
      "The unanswered SumUp count returned no row",
    ).total;
    const listed = requireValue(
      listResult,
      "The unanswered SumUp listing returned no result",
    );
    const rows = resultRows<UnansweredListRow>(listed).map((row) => ({
      createdAt: row.created_at,
      referenceIndex: row.reference_index,
      state: parseSumupRecoveryState(row.recovery_state),
    }));
    return { rows, total };
  };
