import { assert } from "@std/assert";
import { decryptAttendees } from "#db/attendees/pii.ts";
import {
  getRefundCandidates,
  type RefundCandidate,
} from "#features/refunds/candidates.ts";
import { getAttendeesRaw } from "#test-utils/db-helpers/attendees.ts";
import { withTestSession } from "#test-utils/session.ts";

/** Refund candidates for fixtures that deliberately contain only current
 * indexed history. A legacy row means the fixture itself is incomplete. */
export const getCompleteRefundCandidates = async (
  attendees: Parameters<typeof getRefundCandidates>[0],
): Promise<RefundCandidate[]> => {
  const loaded = await withTestSession(() => getRefundCandidates(attendees));
  const problem = {
    complete: "Test refund candidates are complete",
    legacy_unindexed:
      "Test refund candidates contain unindexed payment history",
    provider_unknown:
      "Test refund candidates contain a payment with no recorded provider",
    too_many_references: "Test refund candidates contain too many payment rows",
  } satisfies Record<typeof loaded.kind, string>;
  assert(loaded.kind === "complete", problem[loaded.kind]);
  return loaded.candidates;
};

/** Load and decrypt one listing before applying the production candidate
 * contract. Raw attendee rows do not carry usable PII fields. */
export const getCompleteRefundCandidatesForListing = (
  listingId: number,
): Promise<RefundCandidate[]> =>
  withTestSession(async () =>
    getCompleteRefundCandidates(
      await decryptAttendees(await getAttendeesRaw(listingId)),
    ),
  );
