/** Change the owner password and end all sessions in one transaction. */

import { encrypt } from "#crypto/encryption.ts";
import { hashPassword } from "#crypto/hashing.ts";
import {
  deriveKEK,
  deriveKEKFromPassword,
  unwrapKey,
  wrapDataKeyForPassword,
} from "#crypto/keys.ts";
import type { PasswordHash, WrappedKey } from "#crypto/sealed.ts";
import { logActivity } from "#db/activity-log.ts";
import { withTransaction } from "#db/client.ts";
import { tables } from "#db/select/tables.ts";
import { deleteAllSessions } from "#db/sessions.ts";
import { update } from "#db/write.ts";
import { requireValue } from "#shared/required-value.ts";
import type { User } from "#types";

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

type PasswordChange = "changed" | "conflict" | "unwrap-failed";

export const updateUserPassword = async (
  user: Pick<User, "id" | "kekVersion" | "passwordHash" | "wrappedDataKey">,
  opts: {
    oldPassword: string;
    oldPasswordHash: PasswordHash;
    newPassword: string;
  },
): Promise<PasswordChange> => {
  const wrapped = requireValue(
    user.wrappedDataKey,
    "Active user has no wrapped data key",
  );
  // Legacy accounts use the stored hash alone. New keys need the password.
  const oldKek =
    user.kekVersion >= 2
      ? await deriveKEKFromPassword(opts.oldPassword, opts.oldPasswordHash)
      : await deriveKEK(opts.oldPasswordHash);
  const dk = await unwrapKeyOrNull(wrapped, oldKek);
  if (dk === null) return "unwrap-failed";
  const newHash = await hashPassword(opts.newPassword);
  const encryptedNewHash = await encrypt(newHash);
  const newWrappedDataKey = await wrapDataKeyForPassword(
    dk,
    opts.newPassword,
    newHash,
  );
  // Only the exact encrypted hash that the request verified can authorise a change.
  const change = update(tables.users, {
    kekVersion: 2,
    passwordHash: encryptedNewHash,
    wrappedDataKey: newWrappedDataKey,
  }).where({ id: user.id, passwordHash: user.passwordHash });
  return withTransaction<PasswordChange>(async (tx) => {
    const result = await tx.execute(change);
    if (result.rowsAffected === 0) return "conflict";
    await deleteAllSessions(tx);
    await logActivity("Password changed", undefined, undefined, tx);
    return "changed";
  });
};
