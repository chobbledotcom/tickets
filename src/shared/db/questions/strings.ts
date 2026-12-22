/**
 * String interning for free-text answers.
 *
 * Free-text answers are stored once in a `strings` table (encrypted with the
 * owner key) and referenced by id from `attendee_answers`. This keeps the
 * blob deduped and lets the age-based pruner drop genuinely-unused strings.
 */

import { hmacHash } from "#crypto/hashing.ts";
import { encryptWithOwnerKey } from "#crypto/hybrid.ts";
import type { BlindIndex, OwnerKeyEncrypted } from "#crypto/sealed.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { SqlStatement } from "#db/sql.ts";
import { insertingAll } from "#db/write.ts";
import { nowIso } from "#shared/now.ts";

/** One free-text answer's encrypted text and blind index. */
export type PreparedStringRow = {
  encrypted: OwnerKeyEncrypted;
  /** @unread-fields dynamic-read: attendee-answers/save.ts uses mapBy("text", ...) to index each answer. */
  text: string;
  textIndex: BlindIndex;
};

/** Encrypt and blind-index each unique text before the write opens. */
export const prepareStringRows = async (
  texts: string[],
): Promise<PreparedStringRow[]> => {
  const uniqueTexts = [...new Set(texts)];
  return Promise.all(
    uniqueTexts.map(async (text) => ({
      encrypted: await encryptWithOwnerKey(text, settingsRead.publicKey),
      text,
      textIndex: await hmacHash(text),
    })),
  );
};

/** Insert strings for an answer save that attaches them in the same batch.
 * Callers must not intern rows standalone, because `created` is not refreshed. */
export const internWriteStatements = (
  rows: PreparedStringRow[],
): SqlStatement[] => {
  const created = nowIso();
  return insertingAll(
    tables.strings,
    rows.map((row) => ({
      created,
      encryptedText: row.encrypted,
      textIndex: row.textIndex,
    })),
    { or: "IGNORE" },
  );
};
