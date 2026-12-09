/**
 * Queue of unpaid Square checkouts whose payment link must end. Each checkout
 * has one row carrying the sealed link id needed to end it.
 *
 * Every write checks the state and attempt time the row was read with. Two
 * runners reading one row cannot both succeed — the loser finds no row. State
 * words and moves live in `shared/payment/square-link-end-machine-spec.ts`.
 * This module holds only the SQL that carries them out.
 */

import { encrypt } from "#crypto/encryption.ts";
import { hmacHash } from "#crypto/hashing.ts";
import { stagedLinkEndStatement } from "#db/checkout-pending-answers.ts";
import {
  execute,
  executeBatch,
  executeBatchWithResults,
  queryAll,
} from "#db/client.ts";
import { executeChangedRow } from "#db/guarded-writes.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql, sqlList } from "#db/sql.ts";
import { deleteFrom, insertInto, update } from "#db/write.ts";
import {
  LINK_END_CHECKABLE_NODES,
  parseSquareLinkEndState,
  type SquareLinkEndEventId,
  type SquareLinkEndState,
  squareLinkEndMoveTo,
} from "#payment/square-link-end-machine-spec.ts";
import { isoAfter, nowIso } from "#shared/now.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  SQUARE_LINK_EXPIRY_BATCH,
  SQUARE_LINK_LEASE_MS,
  SQUARE_LINK_RETRY_MS,
} from "#shared/square/limits.ts";

/** One handle row the expiry task is about to act on. The link id stays
 * sealed: this is the queue, not the opening of a row. */
export type DueSquareLinkEnd = {
  /** The next attempt time as read, which every conditional write must match. */
  readonly claimedAt: string;
  readonly sealedHandle: string;
  readonly sessionIndex: string;
  readonly state: SquareLinkEndState;
};

/**
 * The oldest link ends whose attempt time arrived, newest-last so a row that
 * keeps failing cannot hold the front of the queue. A `pending` row is due
 * when its window closed. An `ending` row is due when its lease expired.
 */
/* jscpd:ignore-start -- table-specific due-queue SQL read */
export const getDueSquareLinkEnds = async (): Promise<DueSquareLinkEnd[]> => {
  const rows = await queryAll<{
    next_attempt_at: string;
    sealed_handle: string;
    session_index: string;
    state: string;
  }>(
    sql`SELECT session_index, sealed_handle, state, next_attempt_at
       FROM square_link_ends
      WHERE state IN (${sqlList(LINK_END_CHECKABLE_NODES)})
        AND next_attempt_at <= ${nowIso()}
      ORDER BY next_attempt_at
      LIMIT ${SQUARE_LINK_EXPIRY_BATCH}`,
  );
  /* jscpd:ignore-end */
  return rows.map((row) => ({
    claimedAt: row.next_attempt_at,
    sealedHandle: row.sealed_handle,
    sessionIndex: row.session_index,
    state: parseSquareLinkEndState(row.state),
  }));
};

/** Arguments that stage a cancel handle once Square accepts a checkout. */
type StageSquareLinkEndArgs = [
  sessionId: string,
  linkId: string,
  linkEndsAt: string,
];

/** Statement that stages the cancel handle for a checkout once Square accepts
 * it. The first attempt lands at the window, so no claim can end a link the
 * buyer can still pay. A retried checkout is a new order, so no conflict can
 * name an existing row. */
export const stageSquareLinkEndStatement = async (
  ...[sessionId, linkId, linkEndsAt]: StageSquareLinkEndArgs
): Promise<SqlStatement> => {
  const sessionIndex = await hmacHash(sessionId);
  const sealedHandle = await encrypt(linkId);
  const state = squareLinkEndMoveTo("unwritten", "checkout_created");
  return insertInto(tables.square_link_ends, {
    createdAt: nowIso(),
    linkEndsAt,
    nextAttemptAt: linkEndsAt,
    sealedHandle,
    sessionIndex,
    state,
  });
};

/** Stage the cancel handle for a checkout once Square accepts it. */
export const stageSquareLinkEnd = async (
  ...args: StageSquareLinkEndArgs
): Promise<void> => {
  await execute(await stageSquareLinkEndStatement(...args));
};

/** Write a state and an attempt time to a row that is still as this worker
 * read it. Returns whether the write landed. */
const moveRowAsRead = async (
  row: DueSquareLinkEnd,
  state: string,
  nextAttemptAt: string,
): Promise<boolean> =>
  executeChangedRow(
    update(tables.square_link_ends, {
      nextAttemptAt,
      state,
    }).where({
      nextAttemptAt: row.claimedAt,
      sessionIndex: row.sessionIndex,
      state: row.state,
    }),
  );

/**
 * Claim one row for this worker and grant it a lease to answer inside. Returns
 * the lease's attempt time — the value the following write must match — or
 * null when another worker or the completion got there first.
 */
export const claimSquareLinkEnd = async (
  row: DueSquareLinkEnd,
): Promise<string | null> => {
  const leaseUntil = isoAfter(SQUARE_LINK_LEASE_MS);
  const claimed = await moveRowAsRead(
    row,
    squareLinkEndMoveTo("pending", "claim_due"),
    leaseUntil,
  );
  return claimed ? leaseUntil : null;
};

/** The attempt time a row carries after one event lands on it. A row keeps
 * an attempt time exactly while its state is one the queue still asks
 * about. */
const nextAttemptFor = (event: SquareLinkEndEventId): string =>
  // A lease that expired returns the row to the front of the queue. An
  // answer that proved nothing waits out the failure retry.
  event === "lease_expired" ? nowIso() : isoAfter(SQUARE_LINK_RETRY_MS);

/**
 * Move one row on by the event its delete amounted to. A move to `gone` is
 * the row's deletion: no row survives its own ending. Returns whether this
 * worker's write landed — the loser read another runner's outcome.
 */
export const applySquareLinkEndEvent = async (
  row: DueSquareLinkEnd,
  event: SquareLinkEndEventId,
): Promise<boolean> => {
  const to = squareLinkEndMoveTo(row.state, event);
  if (to === "gone") {
    // Text that the earlier release staged keeps the end the task saw, in
    // the same batch that takes the handle away.
    const [removed] = await executeBatchWithResults([
      handleDelete(row.sessionIndex, row.state, row.claimedAt),
      stagedLinkEndStatement(row.sessionIndex),
    ]);
    return (
      requireValue(removed, "Square link delete result missing").rowsAffected >
      0
    );
  }
  return moveRowAsRead(row, to, nextAttemptFor(event));
};

/** The delete of one row by its index, fenced on the state — and, for a
 * claimed row, the attempt time — it was read with. */
const handleDelete = (
  sessionIndex: string,
  state: string,
  claimedAt?: string,
): SqlStatement =>
  deleteFrom(tables.square_link_ends).where({
    sessionIndex,
    state,
    ...(claimedAt === undefined ? {} : { nextAttemptAt: claimedAt }),
  });

/**
 * Take the handle row away when a payment completes. Conditional on
 * `pending`, so a row the task already claimed stays with the task: its own
 * delete refusal will name the paid order. A Square link dies with its first
 * payment either way, so the staged text keeps this moment as its end. A
 * delivery that does not settle leaves that text for a webhook retry.
 */
export const forgetSquareLinkEnd = async (sessionId: string): Promise<void> => {
  const sessionIndex = await hmacHash(sessionId);
  await executeBatch([
    handleDelete(sessionIndex, "pending"),
    stagedLinkEndStatement(sessionIndex),
  ]);
};
