import { decryptWithOwnerKey } from "#crypto/hybrid.ts";
import type { OwnerKeyEncrypted } from "#crypto/sealed.ts";
import { once } from "#fp";

export type OwnerKeyReader = () => Promise<CryptoKey>;

/** Decrypt one read's answer texts with the same owner key. A read with no
 * encrypted texts does not fetch the key. */
export const ownerAnswerText = (privateKey: OwnerKeyReader) => {
  const key = once(privateKey);
  return async (value: OwnerKeyEncrypted): Promise<string> =>
    decryptWithOwnerKey(value, await key());
};
