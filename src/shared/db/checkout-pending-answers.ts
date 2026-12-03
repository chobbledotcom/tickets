/**
 * The free-text answers that a checkout from an earlier release staged beside
 * its session. That release signed `text_answer_ids` into the price proof and
 * kept the text here, sealed with `DB_ENCRYPTION_KEY`. A current checkout
 * keeps its text in the sealed order, so no checkout writes this table now.
 * The Square link expiry task only writes the end it saw.
 *
 * A session from that release can still be paid after this release goes
 * live. Its booking reads the staged text here, and settlement takes the row
 * back. Drop the table in a later release, once no checkout from before this
 * release can still be paid.
 */

import { decrypt } from "#crypto/encryption.ts";
import { hmacHash } from "#crypto/hashing.ts";
import type { EnvKeyEncrypted } from "#crypto/sealed.ts";
import { execute, queryOne } from "#db/client.ts";
import { among } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql, sqlList } from "#db/sql.ts";
import { deleteFrom, update } from "#db/write.ts";
import type { CheckoutTextAnswers } from "#shared/booking-intent.ts";
import { nowIso } from "#shared/now.ts";
import type { ValidatedPaymentSession } from "#shared/payments.ts";
import { stringRecordJson } from "#shared/validation/stored-json.ts";
import type { PaymentProviderType } from "#types";

type StagedSession = Pick<ValidatedPaymentSession, "id" | "provider">;

const hashedId = async (sessionId: string): Promise<string[]> => [
  await hmacHash(sessionId),
];

/** The keys that the staged row can have for each provider. The earlier
 * release keyed the row by the HMAC of the session id. Stripe and Square keep
 * that id. A SumUp session id is that HMAC itself, or the raw reference when
 * the earlier release already holds the session. */
const STAGED_INDEXES: Record<
  PaymentProviderType,
  (sessionId: string) => Promise<string[]>
> = {
  square: hashedId,
  stripe: hashedId,
  sumup: async (sessionId) => [sessionId, await hmacHash(sessionId)],
};

const stagedIndexes = (session: StagedSession): Promise<string[]> =>
  STAGED_INDEXES[session.provider](session.id);

/** The text that a session from the earlier release staged, in the shape of
 * a current sealed order. Null when settlement already took the row back:
 * a replay of a settled session reads its result, not this text. */
export const readStagedCheckoutAnswersOrNull = async (
  session: StagedSession,
): Promise<CheckoutTextAnswers | null> => {
  const row = await queryOne<{ sealed: EnvKeyEncrypted }>(
    sql`SELECT sealed FROM checkout_pending_answers WHERE session_index IN (${sqlList(await stagedIndexes(session))})`,
  );
  if (row === null) return null;
  const staged = stringRecordJson.read(
    await decrypt(row.sealed),
    "checkout answers",
  );
  return {
    booking: Object.entries(staged).map(([questionId, text]) => ({
      questionId: Number(questionId),
      text,
    })),
  };
};

/** Take back the text that a settled session staged, if it staged any. */
export const dropStagedCheckoutAnswers = async (
  session: StagedSession,
): Promise<void> => {
  const indexes = await stagedIndexes(session);
  await execute(
    deleteFrom(tables.checkout_pending_answers).where((staged) =>
      among(staged.sessionIndex, indexes),
    ),
  );
};

/** The write of now as the end of a Square link whose handle goes, through
 * the expiry task or a payment. A paid link drops its handle before the
 * callback settles, so the prune keeps the staged text through the webhook
 * retries after this end. */
export const stagedLinkEndStatement = (sessionIndex: string): SqlStatement =>
  update(tables.checkout_pending_answers, { linkEndsAt: nowIso() }).where({
    sessionIndex,
  });
