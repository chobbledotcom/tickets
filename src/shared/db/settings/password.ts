/**
 * Owner password change: unwrap the DATA_KEY with the account's current
 * scheme, then re-wrap under the v2 password-bound KEK. The scheme is v2 from
 * the raw password, or v1 from its stored hash. Updates the user row, drops
 * every existing session (force re-login), and returns false when the unwrap
 * fails (a wrong current password).
 */

import { encrypt } from "#crypto/encryption.ts";
import { hashPassword } from "#crypto/hashing.ts";
import {
  deriveKEK,
  deriveKEKFromPassword,
  unwrapKey,
  wrapDataKeyForPassword,
} from "#crypto/keys.ts";
import type { PasswordHash, WrappedKey } from "#crypto/sealed.ts";
import { execute } from "#db/client.ts";
import { tables } from "#db/select/tables.ts";
import { deleteAllSessions } from "#db/sessions.ts";
import { update } from "#db/write.ts";

const unwrapKeyOrNull = async (
  wrapped: WrappedKey,
  kek: CryptoKey,
): Promise<CryptoKey | null> => {
  try {
    return await unwrapKey(wrapped, kek);
  } catch {
    return null;
  }
};

export const updateUserPassword = async (
  userId: number,
  opts: {
    oldPassword: string;
    oldPasswordHash: PasswordHash;
    oldWrappedDataKey: WrappedKey;
    oldKekVersion: number;
    newPassword: string;
  },
): Promise<boolean> => {
  // Unwrap with the account's current scheme (v2 from the raw old password, v1
  // from its stored hash), then always re-wrap under the v2 password-bound KEK.
  const oldKek =
    opts.oldKekVersion >= 2
      ? await deriveKEKFromPassword(opts.oldPassword, opts.oldPasswordHash)
      : await deriveKEK(opts.oldPasswordHash);
  const dk = await unwrapKeyOrNull(opts.oldWrappedDataKey, oldKek);
  if (dk === null) return false;
  const newHash = await hashPassword(opts.newPassword);
  const encryptedNewHash = await encrypt(newHash);
  const newWrappedDataKey = await wrapDataKeyForPassword(
    dk,
    opts.newPassword,
    newHash,
  );
  await execute(
    update(tables.users, {
      kekVersion: 2,
      passwordHash: encryptedNewHash,
      wrappedDataKey: newWrappedDataKey,
    }).where({ id: userId }),
  );
  await deleteAllSessions();
  return true;
};
