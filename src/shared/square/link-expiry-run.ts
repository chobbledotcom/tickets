/**
 * One pass of the Square link expiry task. Takes due link ends, ends each
 * link at Square, and advances its row based on the answer.
 *
 * Nothing here decides money. Ending a link changes no attendee, capacity,
 * or payment state. The webhook and return path own completion, and a
 * payment arriving on an ended link is processed as normal.
 */

import { decrypt } from "#crypto/encryption.ts";
import type { EnvKeyEncrypted } from "#crypto/sealed.ts";
import {
  applySquareLinkEndEvent,
  claimSquareLinkEnd,
  type DueSquareLinkEnd,
  getDueSquareLinkEnds,
} from "#db/square-link-ends.ts";
import type { SquareLinkEndEventId } from "#payment/square-link-end-machine-spec.ts";
import { errorMessage } from "#shared/error-message.ts";
import { ErrorCode, logDebug, logError } from "#shared/logger.ts";
import { dueBatchRunner } from "#shared/maintenance/definition.ts";
import { squareApi } from "#shared/square/api.ts";
import { SQUARE_LINK_EXPIRY_BATCH } from "#shared/square/limits.ts";
import { squareLinkEndEventOf } from "#shared/square/link-end.ts";

const requestLinkEndEvent = async (
  row: DueSquareLinkEnd,
): Promise<SquareLinkEndEventId | null> => {
  try {
    const linkId = await decrypt(row.sealedHandle as EnvKeyEncrypted);
    return squareLinkEndEventOf(await squareApi.endLink(linkId));
  } catch (error) {
    logError({
      code: ErrorCode.SQUARE_CHECKOUT,
      detail: `Square link end failed for ${row.sessionIndex}: ${errorMessage(error)}`,
    });
    return null;
  }
};

/** End one link and record what the answer amounted to.
 *
 * Asking is caught per row: one link blowing up must not stop the rows behind
 * it. Recording the answer is not caught — a refused write is the database's
 * problem, not this row's, and throws to the task's own retry. */
const endOne = async (row: DueSquareLinkEnd): Promise<void> => {
  if (row.state === "ending") {
    // The lease expired without an answer, so the row returns to the queue
    // and the next run claims it afresh.
    const wrote = await applySquareLinkEndEvent(row, "lease_expired");
    logDebug("Square", `Link end lease returned to the queue: ${wrote}`);
    return;
  }
  const leaseUntil = await claimSquareLinkEnd(row);
  if (leaseUntil === null) {
    // Another runner holds the row, or the completion took it.
    return;
  }
  const claimed: DueSquareLinkEnd = {
    ...row,
    claimedAt: leaseUntil,
    state: "ending",
  };
  const event = await requestLinkEndEvent(row);
  if (event === null) {
    // The send failed or no answer arrived, so the row waits for the failure
    // retry. This is the documented outcome of an inconclusive delete.
    await applySquareLinkEndEvent(claimed, "delete_inconclusive");
    return;
  }
  const wrote = await applySquareLinkEndEvent(claimed, event);
  // Losing the write means another runner answered this row first, with the
  // same evidence. Its answer stands, so do not retry: another write only
  // overwrites the attempt time it just set.
  logDebug("Square", `Link end answered ${event}: ${wrote}`);
};

/** One pass of the Square link expiry task: end every due link, then report
 * whether the batch filled. */
export const runSquareLinkExpiry = dueBatchRunner(
  getDueSquareLinkEnds,
  endOne,
  SQUARE_LINK_EXPIRY_BATCH,
);
