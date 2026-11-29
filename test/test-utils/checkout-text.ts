import type { SessionMetadata } from "#shared/payments.ts";
import { signedMeta, singleItem } from "#test-utils/factories.ts";

/** The signed metadata of a checkout that the released build made: one
 * place at 1000, with `text_answer_ids` naming the free-text answer it
 * staged for `questionId`. */
export const releasedTextMeta = (
  listingId: number,
  questionId: number,
  buyer: { email: string; name: string },
): SessionMetadata =>
  signedMeta(
    {
      ...buyer,
      items: singleItem(listingId, 1, 1000),
      text_answer_ids: JSON.stringify({
        [String(listingId)]: [{ q: questionId, s: 1 }],
      }),
    },
    1000,
  );
