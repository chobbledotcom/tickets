/**
 * A checkout's order once its session is settled: booked, or ended with a
 * final handled outcome.
 *
 * A current checkout keeps its typed answers in the sealed order. A checkout
 * from the earlier release staged them in their own row, which settlement
 * takes back.
 */

import { dropStagedCheckoutAnswers } from "#db/checkout-pending-answers.ts";
import type { ValidatedSession } from "#routes/api/webhook-types.ts";

/** Take back the text that a settled session staged. Only a session with
 * text can come from the earlier release with staged text. */
export const dropSettledCheckoutText = async ({
  intent,
  session,
}: ValidatedSession): Promise<void> => {
  if (intent.textAnswers !== undefined) {
    await dropStagedCheckoutAnswers(session);
  }
};
