/**
 * The whole order of a Stripe or Square checkout, sealed before the buyer
 * leaves. The provider's metadata holds one token, and nothing else the order
 * needs, so the order can be any size and carry any answer.
 *
 * The row rests under the HMAC of the token, and a fresh data key is wrapped
 * with the token itself. A database dump, even with `DB_ENCRYPTION_KEY`, holds
 * no token, so it opens no row. Cleanup allows for the provider checkout
 * and retry windows. A settled session keeps only a receipt with no personal
 * details.
 */

import { decryptWithKey } from "#crypto/encryption.ts";
import { hmacHash } from "#crypto/hashing.ts";
import { unwrapKeyWithToken } from "#crypto/keys.ts";
import type { KeyEncrypted, WrappedKey } from "#crypto/sealed.ts";
import { sealUnderToken } from "#crypto/token-seal.ts";
import { generateSecureToken } from "#crypto/utils.ts";
import { execute, queryOnePrimary } from "#db/client.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { insertInto, update } from "#db/write.ts";
import { nowIso } from "#shared/now.ts";
import { stringRecordJson } from "#shared/validation/stored-json.ts";

/** What opening a token found. A row that is gone and a row that will not open
 * are told apart, because an admin reads them differently. */
export type BundleRead =
  | { status: "opened"; record: Record<string, string> }
  | { status: "missing" }
  | { status: "unreadable" };

/** A record sealed under a fresh data key that the token wraps, with the
 * index the row rests under. */
const sealUnder = async (token: string, record: Record<string, string>) => {
  const { index, sealed, wrappedKey } = await sealUnderToken(
    token,
    record,
    "checkout bundle",
  );
  return { sealed, tokenIndex: index, wrappedKey };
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
  const { tokenIndex, ...changes } = await sealUnder(token, record);
  await execute(
    update(tables.checkout_bundles, changes).where({
      tokenIndex,
      ...(previousCiphertext === undefined
        ? {}
        : { sealed: previousCiphertext }),
    }),
  );
};

/** Statement that starts a Square order's retention clock once Square creates
 * the link. The seal predates the link and must not shorten the link's retry
 * window. */
export const linkCheckoutBundleToSessionStatement = async (
  token: string,
  sessionId: string,
): Promise<SqlStatement> =>
  update(tables.checkout_bundles, {
    createdAt: nowIso(),
    sessionIndex: await hmacHash(sessionId),
  }).where({ tokenIndex: await hmacHash(token) });

/** After Square creates the link, start its retention clock. */
export const linkCheckoutBundleToSession = async (
  token: string,
  sessionId: string,
): Promise<void> => {
  await execute(await linkCheckoutBundleToSessionStatement(token, sessionId));
};

type SealedBundle = { sealed: KeyEncrypted; wrapped_key: WrappedKey };

/** The read uses the primary, because a lagging replica can miss a row that
 * was just written. */
const loadBundle = async (token: string): Promise<SealedBundle | null> =>
  queryOnePrimary<SealedBundle>(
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

/** Replace the order that a token opens with what `change` makes of it. A
 * row that is gone or does not open, or a null from `change`, keeps the row.
 * The write replaces only the row that it read. */
export const changeCheckoutBundle = async (
  token: string,
  change: (record: Record<string, string>) => Record<string, string> | null,
): Promise<void> => {
  const row = await loadBundle(token);
  if (row === null) return;
  const bundle = await openBundle(row, token);
  if (bundle.status !== "opened") return;
  const record = change(bundle.record);
  if (record === null) return;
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
