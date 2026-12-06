// effects: pure
/**
 * A string record sealed under a fresh data key that a token wraps. The row
 * rests under the HMAC of the token, so only the token opens the record.
 */

import { decryptWithKey, encryptWithKey } from "#crypto/encryption.ts";
import { hmacHash } from "#crypto/hashing.ts";
import {
  generateDataKey,
  unwrapKeyWithToken,
  wrapKeyWithToken,
} from "#crypto/keys.ts";
import type { KeyEncrypted, WrappedKey } from "#crypto/sealed.ts";
import { stringRecordJson } from "#shared/validation/stored-json.ts";

type StringRecord = Record<string, string>;

export type TokenSealed = {
  index: string;
  sealed: KeyEncrypted;
  wrappedKey: WrappedKey;
};

/** Re-encrypt `record` under an already-unwrapped `dataKey`. */
export const resealWithKey = (
  dataKey: CryptoKey,
  record: StringRecord,
  context: string,
): Promise<KeyEncrypted> =>
  encryptWithKey(stringRecordJson.write(record, context), dataKey);

/** Seal `record` under `token`. `context` names the record in a write
 * error. */
export const sealUnderToken = async (
  token: string,
  record: StringRecord,
  context: string,
): Promise<TokenSealed> => {
  const dataKey = await generateDataKey();
  const [index, wrappedKey, sealed] = await Promise.all([
    hmacHash(token),
    wrapKeyWithToken(dataKey, token),
    resealWithKey(dataKey, record, context),
  ]);
  return { index, sealed, wrappedKey };
};

/** Unwrap `wrappedKey` with `token`, decrypt `sealed`, and parse the stored
 * string record. Hands back the unwrapped key too so a caller can re-seal a
 * replacement record without re-deriving it. */
export const openUnderToken = async (
  wrappedKey: WrappedKey,
  sealed: KeyEncrypted,
  token: string,
  context: string,
): Promise<{ dataKey: CryptoKey; record: StringRecord }> => {
  const dataKey = await unwrapKeyWithToken(wrappedKey, token);
  const record = stringRecordJson.read(
    await decryptWithKey(sealed, dataKey),
    context,
  );
  return { dataKey, record };
};
