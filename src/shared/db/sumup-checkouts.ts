/**
 * SumUp holds the reference that opens a sealed order. The reference index
 * names the checkout in payment records and on the return page. It cannot
 * open the order.
 *
 * The stored SumUp-side checkout id is not sensitive, and lets the webhook
 * reject checkouts we never created without an API call.
 */

import { decryptWithKey, encryptWithKey } from "#crypto/encryption.ts";
import { hmacHash } from "#crypto/hashing.ts";
import {
  generateDataKey,
  unwrapKeyWithToken,
  wrapKeyWithToken,
} from "#crypto/keys.ts";
import type { KeyEncrypted, WrappedKey } from "#crypto/sealed.ts";
import { execute, queryOne } from "#db/client.ts";
import type { Matching, Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { type Changes, insertInto, update } from "#db/write.ts";
import { recoveryMoveTo } from "#payment/sumup-recovery-machine-spec.ts";
import { SUMUP_FIRST_CHECK_MS } from "#shared/limits.ts";
import { isoAfter, nowIso } from "#shared/now.ts";
import { stringRecordJson } from "#shared/validation/stored-json.ts";

/** The order stays sealed until a provider read gives us its reference. */
export type SealedSumupCheckout = {
  metadata: KeyEncrypted;
  referenceIndex: string;
  sumupId: string;
  wrappedKey: WrappedKey;
};

/** Persist booking metadata for a checkout, encrypted under its reference. */
export const storeSumupCheckout = async (
  reference: string,
  metadata: Record<string, string>,
): Promise<string> => {
  const dataKey = await generateDataKey();
  const [referenceIndex, wrappedKey, ciphertext] = await Promise.all([
    hmacHash(reference),
    wrapKeyWithToken(dataKey, reference),
    encryptWithKey(
      stringRecordJson.write(metadata, "sumup_checkouts.metadata"),
      dataKey,
    ),
  ]);
  await execute(
    insertInto(tables.sumup_checkouts, {
      createdAt: nowIso(),
      metadata: ciphertext,
      // No checkout id yet, so there is nothing to ask SumUp about and nothing
      // to schedule. Both land together when creation succeeds.
      nextCheckAt: null,
      recoveryState: "staged",
      referenceIndex,
      sumupId: "",
      wrappedKey,
    }),
  );
  return referenceIndex;
};

/** Change the checkout rows that `where` keeps, and give the count of rows that
 *  changed. */
export const changeSumupCheckouts = async (
  changes: Changes<"sumup_checkouts">,
  where: Matching<Node<"sumup_checkouts">>,
): Promise<number> =>
  (await execute(update(tables.sumup_checkouts, changes).where(where)))
    .rowsAffected;

/** Record the SumUp-side checkout id once creation succeeds, and put the row
 * in the queue that will ask SumUp what became of it. The id and the state
 * land in one write because a row carrying one without the other is a shape
 * {@link recoveryNodeOf} refuses. */
export const setSumupCheckoutId = async (
  referenceIndex: string,
  sumupId: string,
): Promise<void> => {
  const changed = await changeSumupCheckouts(
    {
      nextCheckAt: isoAfter(SUMUP_FIRST_CHECK_MS),
      recoveryState: recoveryMoveTo("staged", "checkout_created"),
      sumupId,
    },
    { recoveryState: "staged", referenceIndex },
  );
  // The hosted URL must never reach a customer while this checkout's
  // callbacks are still refused as unknown. Creation fails here — before the
  // URL is exposed — when the id did not land on exactly one row.
  if (changed !== 1) {
    throw new Error(
      `Staging the SumUp checkout id updated ${changed} rows, expected exactly 1`,
    );
  }
};

/** Find the sealed order by the webhook id or the buyer's return id. */
export const getSealedSumupCheckout = async (
  lookup: { sumupId: string } | { referenceIndex: string },
): Promise<SealedSumupCheckout | null> => {
  const where =
    "sumupId" in lookup
      ? sql`sumup_id = ${lookup.sumupId}`
      : sql`reference_index = ${lookup.referenceIndex}`;
  const row = await queryOne<{
    metadata: KeyEncrypted;
    reference_index: string;
    sumup_id: string;
    wrapped_key: WrappedKey;
  }>(
    sql`SELECT metadata, reference_index, sumup_id, wrapped_key FROM sumup_checkouts WHERE ${where}`,
  );
  if (!row) return null;
  return {
    metadata: row.metadata,
    referenceIndex: row.reference_index,
    sumupId: row.sumup_id,
    wrappedKey: row.wrapped_key,
  };
};

/** Verify the provider reference without opening the order. */
export const matchesSumupCheckoutReference = async (
  sealed: SealedSumupCheckout,
  reference: string,
): Promise<boolean> => (await hmacHash(reference)) === sealed.referenceIndex;

/** Open a sealed order only if the provider reference names this row. */
export const openSumupCheckout = async (
  sealed: SealedSumupCheckout,
  reference: string,
) => {
  const { metadata, referenceIndex, wrappedKey } = sealed;
  if (!(await matchesSumupCheckoutReference(sealed, reference))) return null;
  const key = await unwrapKeyWithToken(wrappedKey, reference);
  const context = `sumup_checkouts.metadata for reference_index ${referenceIndex}`;
  return {
    metadata: stringRecordJson.read(
      await decryptWithKey(metadata, key),
      context,
    ),
    replaceOrder: async (record: Record<string, string>): Promise<void> => {
      const receipt = await encryptWithKey(
        stringRecordJson.write(record, context),
        key,
      );
      await changeSumupCheckouts(
        { metadata: receipt },
        { metadata, referenceIndex },
      );
    },
  };
};
