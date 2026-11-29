import { decryptWithOwnerKey } from "#crypto/hybrid.ts";
import type { OwnerKeyEncrypted } from "#crypto/sealed.ts";

export type OwnerKeyReader = () => Promise<CryptoKey>;

/** Decrypt one read's answer texts with the same owner key. A read with no
 * encrypted texts does not fetch the key. */
export const ownerAnswerText = (privateKey: OwnerKeyReader) => {
  let key: Promise<CryptoKey> | undefined;
  return async (value: OwnerKeyEncrypted): Promise<string> => {
    key ??= privateKey();
    return decryptWithOwnerKey(value, await key);
  };
};
