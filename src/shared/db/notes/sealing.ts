/**
 * Sealing a note's text, and opening it back up.
 *
 * The two note kinds seal differently (see ./types.ts). Each sealing method is
 * named once here, and everything else works with a sealed note.
 */

import { decrypt, encrypt } from "#crypto/encryption.ts";
import { decryptWithOwnerKey, encryptWithOwnerKey } from "#crypto/hybrid.ts";
import type { EnvKeyEncrypted, OwnerKeyEncrypted } from "#crypto/sealed.ts";
import { settingsRead } from "#db/settings/read.ts";
import { mapParallel } from "#fp";
import { requireRequestPrivateKey } from "#shared/session/private-key.ts";
import type { SystemNote, SystemNoteRow, SystemNoteType } from "./types.ts";

type SealedNote = OwnerKeyEncrypted | EnvKeyEncrypted;

/** How each kind of note is sealed. A new kind is a new entry here, and the
 *  compiler asks for it everywhere the kinds are handled. */
const SEAL_AS: Record<SystemNoteType, (note: string) => Promise<SealedNote>> = {
  owner: (note) => encryptWithOwnerKey(note, settingsRead.publicKey),
  system: (note) => encrypt(note),
};

export const sealNote = (
  type: SystemNoteType,
  note: string,
): Promise<SealedNote> => SEAL_AS[type](note);

/**
 * Open one note's text without a guard. A failure here can only mean the data
 * key itself is broken, in which case personal details also fail and the page
 * never renders. A placeholder only hides a whole-system failure behind an
 * unreachable branch. Let it throw.
 */
export const openNote = async (row: SystemNoteRow): Promise<SystemNote> => {
  const { systemName: _systemName, ...visible } = row;
  return { ...visible, note: await openText(row) };
};

const openText = async (row: SystemNoteRow): Promise<string> =>
  row.type === "owner"
    ? decryptWithOwnerKey(
        row.note as OwnerKeyEncrypted,
        await requireRequestPrivateKey(),
      )
    : decrypt(row.note as EnvKeyEncrypted);

export const openNotes = (rows: readonly SystemNoteRow[]) =>
  mapParallel(openNote)([...rows]);
