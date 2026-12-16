// effects: pure
/**
 * Ends a Square payment link, and reads Square's delete answer into the one
 * event that answer proves.
 *
 * Only `cancelled_order_id` proves the order went CANCELED. Square answered
 * 200 without it while the link stayed payable and was later paid. That shape
 * is a failure, not a success. A 404 proves the link is already
 * gone. A refusal that names a paid or completed order ends the row too,
 * because the webhook and the return path own completion. Every other answer
 * proves nothing, and the row waits out the failure retry.
 */

import * as v from "valibot";
import type { SquareLinkEndEventId } from "#payment/square-link-end-machine-spec.ts";
import type { FetchResult } from "#shared/fetch.ts";
import { parseJsonOrNull } from "#shared/read-json.ts";
import type { SquareClient } from "#shared/square/client.ts";
import { NonEmptyTextSchema } from "#shared/validation/string.ts";

/** The one Square client method ending a payment link asks for, named through
 * the real client type so the field stays a read. */
type LinkEndSquareClient = {
  checkout: {
    paymentLinks: Pick<SquareClient["checkout"]["paymentLinks"], "cancel">;
  };
};

/** Ask Square to end one payment link. The answer is the whole HTTP result,
 * because the classifier reads the status and the refusal words itself. The
 * task runs only where Square is configured, so a missing client is raised,
 * not worked around. */
export const endSquareLink = async (
  getClient: () => Promise<LinkEndSquareClient | null>,
  linkId: string,
): Promise<FetchResult> => {
  const client = await getClient();
  if (!client) {
    throw new Error("Square is not configured, so no link can be ended");
  }
  return client.checkout.paymentLinks.cancel({ linkId });
};

const CancelledLinkBodySchema = v.object({
  cancelled_order_id: NonEmptyTextSchema,
});

/** Square words a paid or completed refusal in the error `code` or `detail`.
 * The match is whole words only: "UNPAID" contains "PAID", but an unpaid
 * order can still end. */
const PaidWordSchema = v.pipe(v.string(), v.regex(/\b(PAID|COMPLETED)\b/));

const PaidOrderErrorSchema = v.union([
  v.object({ code: PaidWordSchema }),
  v.object({ detail: PaidWordSchema }),
]);

const RefusalBodySchema = v.object({ errors: v.array(v.unknown()) });

/** The one event Square's delete answer proves. */
export const squareLinkEndEventOf = (
  answer: FetchResult,
): SquareLinkEndEventId => {
  if (answer.status === 404) return "delete_answered_missing";
  const body = parseJsonOrNull(answer.text);
  if (answer.ok) {
    return v.is(CancelledLinkBodySchema, body)
      ? "delete_answered_cancelled"
      : "delete_inconclusive";
  }
  return v.is(RefusalBodySchema, body) &&
    body.errors.some((entry) => v.is(PaidOrderErrorSchema, entry))
    ? "delete_refused_paid"
    : "delete_inconclusive";
};
