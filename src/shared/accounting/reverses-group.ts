/** Backfill `transfers.reverses_group` — the booking order each refund leg
 *  reverses — onto rows posted before the column existed.
 *
 * Every refund leg is posted by {@link mapRefund}, which derives the refund
 * event's group as `refundEventGroup(bookingGroup)` from one order's own legs.
 * The derivation is deterministic, so re-computing it here attributes every
 * stored refund leg exactly. Anything left over is data no derivation can
 * name, and the caller refuses rather than guess.
 *
 * The scan runs in keyset pages on the event-group index, checkpointed into
 * settings after each page, so a stopped run resumes rather than re-walking.
 */

import { refundEventGroup } from "#accounting/mappers.ts";
import { executeBatch, queryAllPrimary, queryOnePrimary } from "#db/client.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql, sqlList, sqlRows } from "#db/sql.ts";
import { deleteFrom, insertInto } from "#db/write.ts";
import { collectPages } from "#fp";
import { followAsync } from "#shared/fp-cells.ts";
import { requireValue } from "#shared/required-value.ts";
import { isPositiveSafeInteger } from "#shared/validation/number.ts";

/** One (refund group → booking group) attribution. */
type ReversesPair = readonly [refundGroup: string, bookingGroup: string];

/** Keyset page of event groups, and pairs per UPDATE statement. Both keep
 *  every statement far below libsql's 32,766-variable ceiling. */
const GROUP_PAGE = 5000;

/** Refund legs are exactly the `refund_`-prefixed kinds (`refundKind` prefixes
 *  every mapped reversal). GLOB keeps `_` literal, unlike LIKE. */
const REFUND_KIND = sql`GLOB 'refund_*'`;

/** The settings row holding the walk's position. A stopped run leaves it
 *  behind. A finished run leaves {@link CURSOR_COMPLETE} in it. */
const CURSOR_KEY = "backfill_reverses_group_cursor";

/** One page of distinct event groups meeting `condition`, keyed past the
 *  page's start, in index order. */
const eventGroupsPage = (
  pageSize: number,
  condition: SqlStatement,
): Promise<{ event_group: string }[]> =>
  queryAllPrimary<{ event_group: string }>(
    sql`SELECT DISTINCT event_group FROM transfers WHERE ${condition} ORDER BY event_group LIMIT ${pageSize}`,
  );

/** Keyset cursor over the event-group index. Branded, so a plain `+=`
 *  concatenation of two cursors is a type error instead of a page replay. */
type GroupCursor = string & { readonly is: "GroupCursor" };

const cursorOf = (group: string): GroupCursor => group as GroupCursor;

/** Every page's last group becomes the next cursor, brand-checked above. */
const cursorAfter = (page: readonly { event_group: string }[]): GroupCursor =>
  cursorOf(
    requireValue(page.at(-1), "backfillReversesGroup: empty page").event_group,
  );

/** The cursor's terminal value: the walk finished and the final scan found no
 *  orphans. Kept, never deleted, because the migration runner verifies and
 *  marks the migration only after up() returns. A run that deleted the row
 *  here makes an unverified retry re-walk every page. A request whose
 *  budget ended exactly at the finish repeats that forever and blocks the
 *  upgrade. The retried up() reads the mark and returns, so verify always runs
 *  with budget. Same shape as the activity-log backfill's terminal mark. */
const CURSOR_COMPLETE: GroupCursor = cursorOf("complete");

/** The pairs of one booking-group page whose refund event actually exists. */
const pagePairs = async (
  pageSize: number,
  bookingGroups: readonly string[],
): Promise<ReversesPair[]> => {
  const paired: ReversesPair[] = await Promise.all(
    bookingGroups.map(
      async (group): Promise<ReversesPair> => [
        await refundEventGroup(group),
        group,
      ],
    ),
  );
  const stored = await eventGroupsPage(
    pageSize,
    sql`kind ${REFUND_KIND} AND event_group IN (${sqlList(paired.map(([refundGroup]) => refundGroup))})`,
  );
  const storedGroups = new Set(stored.map((row) => row.event_group));
  return paired.filter(([refundGroup]) => storedGroups.has(refundGroup));
};

/** Stamp one page's pairs in a single UPDATE, joining each refund event's
 *  legs through the event-group index. */
const pageUpdate = (pairs: readonly ReversesPair[]): SqlStatement =>
  sql`WITH pairs(refund_group, booking_group) AS (VALUES ${sqlRows(pairs)}) UPDATE transfers SET reverses_group = pairs.booking_group FROM pairs WHERE transfers.event_group = pairs.refund_group AND transfers.kind ${REFUND_KIND} AND transfers.reverses_group = ''`;

/** Every refund group still carrying an unattributed leg, page by page. */
const unattributedRefundGroups = (pageSize: number): Promise<string[]> =>
  collectPages(cursorOf(""), async (after) => {
    const page = await eventGroupsPage(
      pageSize,
      sql`kind ${REFUND_KIND} AND reverses_group = '' AND event_group > ${after}`,
    );
    return page.length === 0
      ? { items: [], next: null }
      : {
          items: page.map((row) => row.event_group),
          next: cursorAfter(page),
        };
  });

/** The walk's resumed position, or '' when the run starts fresh. */
const readCursor = async (): Promise<GroupCursor> => {
  const row = await queryOnePrimary<{ value: string }>(
    sql`SELECT value FROM settings WHERE key = ${CURSOR_KEY}`,
  );
  return cursorOf(row?.value ?? "");
};

/** Checkpoint the walk so a budget-stopped retry resumes here, never before. */
const saveCursor = (after: GroupCursor): Promise<unknown> =>
  executeBatch([
    insertInto(
      tables.settings,
      { key: CURSOR_KEY, value: after },
      { or: "REPLACE" },
    ),
  ]);

/** Drop the checkpoint so the next run walks from the start. Only the orphan
 *  refusal runs it. A clean finish writes {@link CURSOR_COMPLETE} instead. */
const clearCursor = (): Promise<unknown> =>
  executeBatch([deleteFrom(tables.settings).where({ key: CURSOR_KEY })]);

/**
 * Attribute every stored refund leg to the booking order it reversed.
 * Idempotent: only still-empty links are written. Refuses, naming the orphan
 * refund groups, when a refund leg cannot be attributed — ledger rows nothing
 * derivable names are operator-repairable data, never a silent guess.
 *
 * `pageSize` (the per-page group count, defaulting to the edge-budget
 * {@link GROUP_PAGE}) is lowered in tests to exercise the multi-page cursor
 * and the resume checkpoint.
 */
export const backfillReversesGroup = async (
  pageSize: number = GROUP_PAGE,
): Promise<void> => {
  // A zero or negative page size walks nothing yet still writes the terminal
  // mark, so the walk stays skipped forever. Refuse it before any read.
  if (!isPositiveSafeInteger(pageSize)) {
    throw new RangeError(
      `backfillReversesGroup: pageSize must be a positive whole number, got ${pageSize}`,
    );
  }
  const initialCursor = await readCursor();
  if (initialCursor === CURSOR_COMPLETE) return;
  await followAsync(initialCursor, async (after) => {
    const bookingGroups = await eventGroupsPage(
      pageSize,
      sql`kind NOT ${REFUND_KIND} AND event_group > ${after}`,
    );
    if (bookingGroups.length === 0) return;
    const next = cursorAfter(bookingGroups);
    const pairs = await pagePairs(
      pageSize,
      bookingGroups.map((row) => row.event_group),
    );
    if (pairs.length > 0) await executeBatch([pageUpdate(pairs)]);
    await saveCursor(next);
    return next;
  });

  const orphans = await unattributedRefundGroups(pageSize);
  if (orphans.length > 0) {
    // Clear the checkpoint before any refusal: an operator repairs an orphan
    // by restoring legs that sit BEFORE the walked cursor. Leaving the
    // checkpoint makes the retried walk skip the repaired region forever.
    await clearCursor();
    throw new Error(
      "refund legs with no booking order they reverse: " +
        orphans.join(", ") +
        " — repair the orphaned refund legs or their missing order, then re-run",
    );
  }
  await saveCursor(CURSOR_COMPLETE);
};
