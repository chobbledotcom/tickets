/**
 * A string record sealed under a fresh data key that a token wraps. The row
 * rests under the HMAC of the token, so only the token opens the record.
 */

import { encryptWithKey } from "#crypto/encryption.ts";
import { hmacHash } from "#crypto/hashing.ts";
import { generateDataKey, wrapKeyWithToken } from "#crypto/keys.ts";
import type { KeyEncrypted, WrappedKey } from "#crypto/sealed.ts";
import { stringRecordJson } from "#shared/validation/stored-json.ts";

export type TokenSealed = {
  index: string;
  sealed: KeyEncrypted;
  wrappedKey: WrappedKey;
};

/** Seal `record` under `token`. `context` names the record in a write
 * error. */
export const sealUnderToken = async (
  token: string,
  record: Record<string, string>,
  context: string,
): Promise<TokenSealed> => {
  const dataKey = await generateDataKey();
  const [index, wrappedKey, sealed] = await Promise.all([
    hmacHash(token),
    wrapKeyWithToken(dataKey, token),
    encryptWithKey(stringRecordJson.write(record, context), dataKey),
  ]);
  return { index, sealed, wrappedKey };
};

/** A write that seals a record under a token and stores it. */
export type TokenSealWrite = (
  token: string,
  record: Record<string, string>,
) => Promise<void>;
