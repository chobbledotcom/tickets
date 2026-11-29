/**
 * The whole order of a Stripe or Square checkout, sealed before the buyer
 * leaves. The provider's metadata holds one token, and nothing else the order
 * needs, so the order can be any size and carry any answer.
 *
 * The row rests under the HMAC of the token, and a fresh data key is wrapped
 * with the token itself. A database dump, even with `DB_ENCRYPTION_KEY`, holds
 * no token, so it opens no row. A settled session keeps only a receipt
 * with no personal details. Cleanup allows for the provider checkout and
 * retry windows.
 */

import { decryptWithKey, encryptWithKey } from "#crypto/encryption.ts";
import { hmacHash } from "#crypto/hashing.ts";
import {
  generateDataKey,
  unwrapKeyWithToken,
  wrapKeyWithToken,
} from "#crypto/keys.ts";
import type { KeyEncrypted, WrappedKey } from "#crypto/sealed.ts";
import { generateSecureToken } from "#crypto/utils.ts";
import { execute, queryOne } from "#db/client.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { insertInto, update } from "#db/write.ts";
import { WEBHOOK_RETRY_WINDOW_DAYS } from "#shared/limits.ts";
import { DAY_MS, nowIso } from "#shared/now.ts";
import { withoutCheckoutText } from "#shared/session-metadata.ts";
import { stringRecordJson } from "#shared/validation/stored-json.ts";

/** The Stripe expiry starts before the bundle is stored. Keep the bundle
 * past the longest possible expiry and the retry window. */
export const CHECKOUT_BUNDLE_RETENTION_MS =
  (1 + WEBHOOK_RETRY_WINDOW_DAYS) * DAY_MS;

/** What opening a token found. A row that is gone and a row that will not open
 * are told apart, because an admin reads them differently. */
export type BundleRead =
  | { status: "opened"; record: Record<string, string> }
  | { status: "missing" }
  | { status: "unreadable" };

/** A record sealed under a fresh data key that the token wraps, with the
 * index the row rests under. */
const sealUnder = async (token: string, record: Record<string, string>) => {
  const dataKey = await generateDataKey();
  const [tokenIndex, wrappedKey, sealed] = await Promise.all([
    hmacHash(token),
    wrapKeyWithToken(dataKey, token),
    encryptWithKey(stringRecordJson.write(record, "checkout bundle"), dataKey),
  ]);
  return { sealed, tokenIndex, wrappedKey };
};

/** Seal an order and give back the token that opens it. The token is the only
 * way back in, so the caller must hand it to the provider and keep no copy. */
export const sealCheckoutBundle = async (
  record: Record<string, string>,
): Promise<string> => {
  const token = generateSecureToken();
  await execute(
    insertInto(tables.checkout_bundles, {
      createdAt: nowIso(),
      ...(await sealUnder(token, record)),
    }),
  );
  return token;
};

/** Seal a new record under a token that already names a row: the record that
 * a settled session keeps in place of its order. */
export const rewriteCheckoutBundle = async (
  token: string,
  record: Record<string, string>,
  previousCiphertext?: KeyEncrypted,
): Promise<void> => {
  const { sealed, tokenIndex, wrappedKey } = await sealUnder(token, record);
  await execute(
    update(tables.checkout_bundles, { sealed, wrappedKey }).where({
      tokenIndex,
      ...(previousCiphertext === undefined
        ? {}
        : { sealed: previousCiphertext }),
    }),
  );
};

/** Name the checkout that a sealed order belongs to, after the provider
 * makes it. A Square checkout can take payment for the link's whole lifetime,
 * so the prune keeps the order that long (see `prune.ts`). */
export const linkCheckoutBundleToSession = async (
  token: string,
  sessionId: string,
): Promise<void> => {
  await execute(
    update(tables.checkout_bundles, {
      createdAt: nowIso(),
      sessionIndex: await hmacHash(sessionId),
    }).where({ tokenIndex: await hmacHash(token) }),
  );
};

type SealedBundle = { sealed: KeyEncrypted; wrapped_key: WrappedKey };

const loadBundle = async (token: string): Promise<SealedBundle | null> =>
  queryOne<SealedBundle>(
    sql`SELECT sealed, wrapped_key FROM checkout_bundles WHERE token_index = ${await hmacHash(token)}`,
  );

const openBundle = async (
  row: SealedBundle,
  token: string,
): Promise<BundleRead> => {
  try {
    const dataKey = await unwrapKeyWithToken(row.wrapped_key, token);
    const json = await decryptWithKey(row.sealed, dataKey);
    return {
      record: stringRecordJson.read(json, "checkout bundle"),
      status: "opened",
    };
  } catch {
    // A row that will not open has no text we can use.
    return { status: "unreadable" };
  }
};

/** A rejected charge needs its other order facts for refund replay. */
export const redactBundleAnswers = async (token: string): Promise<void> => {
  const row = await loadBundle(token);
  if (row === null) return;
  const bundle = await openBundle(row, token);
  if (bundle.status !== "opened") return;
  const record = withoutCheckoutText(bundle.record);
  if (record === null) return;
  // This write must not replace a receipt another callback stored.
  await rewriteCheckoutBundle(token, record, row.sealed);
};

/** Open the order that a token seals. A row that fails to unwrap, decrypt or
 * parse is damaged or was never ours. It reads as `unreadable`, and the caller
 * raises it. */
export const openCheckoutBundle = async (
  token: string,
): Promise<BundleRead> => {
  const row = await loadBundle(token);
  return row === null ? { status: "missing" } : openBundle(row, token);
};
