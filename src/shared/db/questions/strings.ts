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
import { settings } from "#db/settings.ts";
import type { SqlStatement } from "#db/sql.ts";
import { insertingAll } from "#db/write.ts";
import { nowIso } from "#shared/now.ts";

/** One free-text answer's encrypted payload plus its blind index and plaintext. */
export type PreparedStringRow = {
  encrypted: OwnerKeyEncrypted;
  text: string;
  textIndex: BlindIndex;
};

/** Encrypt and blind-index each unique text before opening a write transaction. */
export const prepareStringRows = async (
  texts: string[],
): Promise<PreparedStringRow[]> => {
  const uniqueTexts = [...new Set(texts)];
  return Promise.all(
    uniqueTexts.map(async (text) => ({
      encrypted: await encryptWithOwnerKey(text, settings.publicKey),
      text,
      textIndex: await hmacHash(text),
    })),
  );
};

/** Inserts the encrypted strings that the answer save resolves by blind index. */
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
