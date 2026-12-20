/**
 * Reading and writing notes (the `system_notes` table).
 *
 * Every read and write names the record the notes are about, so one shape
 * serves every kind of record: see ./target.ts.
 */

import { attendeeIdsOnListing } from "#db/attendees/booked-lines.ts";
import { attendeeNames } from "#db/attendees/queries.ts";
import { execute, executeBatchWithResults, type TxScope } from "#db/client.ts";
import {
  combinePageParts,
  knownPart,
  pageRows,
  projectPageRows,
} from "#db/fill-together.ts";
import { addNoteImageUrls } from "#db/image-urls.ts";
import { readOneRow, readRows } from "#db/read.ts";
import {
  type Condition,
  inQuery,
  wholeCondition,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { type RowsStatement, type SqlStatement, typedSql } from "#db/sql.ts";
import { deleteFrom, insertInto } from "#db/write.ts";
import { nowIso } from "#shared/now.ts";
import { requireValue } from "#shared/required-value.ts";
import { openNote, openNotes, sealNote } from "./sealing.ts";
import { type NoteEntity, type NoteTarget, noteTargets } from "./target.ts";
import type {
  SystemNote,
  SystemNoteName,
  SystemNoteRow,
  SystemNoteType,
} from "./types.ts";

const storedSystemNoteName = ({ key, purpose }: SystemNoteName): string =>
  `system-note:1:${JSON.stringify([purpose, key])}`;

const writeNote = async (
  type: SystemNoteType,
  target: NoteTarget,
  note: string,
  name: SystemNoteName | null,
  transaction?: TxScope,
): Promise<number | null> => {
  if (name?.key === "") throw new Error("A named system note needs a key");
  // A named note is unique by its name, so a replayed write is a no-op. A
  // resumable flow can re-run its note step without a second copy landing.
  const statement = insertInto(
    tables.system_notes,
    {
      created: nowIso(),
      entityId: target.id,
      entityType: target.kind,
      note: await sealNote(type, note),
      systemName: name === null ? null : storedSystemNoteName(name),
      type,
    },
    type === "owner"
      ? { when: wholeCondition(noteTargets.existsSql(target.kind, target.id)) }
      : name === null
        ? {}
        : { or: "IGNORE" },
  );
  const result =
    transaction === undefined
      ? await execute(statement)
      : await transaction.execute(statement);
  return result.rowsAffected === 1
    ? Number(
        requireValue(
          result.lastInsertRowid,
          "The note insert did not return an ID",
        ),
      )
    : null;
};

/**
 * Record a note the app wrote itself. The text MUST be free of personal
 * details. It is sealed with the symmetric DB key so a path with no owner
 * session can write it. Anyone with a database dump and that key can read it.
 * Give the note an indexed name to make it once-only. Its lifecycle is managed
 * and replays dropped without opening any text. The answer says whether this
 * call wrote the note, so a caller can do its own once-only work beside it.
 */
export const createSystemNote = async (
  target: NoteTarget,
  note: string,
  name?: SystemNoteName,
  transaction?: TxScope,
): Promise<boolean> =>
  (await writeNote("system", target, note, name ?? null, transaction)) !== null;

/** Record an operator's note, sealed with the owner public key. */
export const createOwnerNote = (
  target: NoteTarget,
  note: string,
  transaction?: TxScope,
): Promise<number | null> =>
  writeNote("owner", target, note, null, transaction);

/** The notes, under the name of their table. The conditions of a note target
 *  name their columns bare. */
const notes = () => from(tables.system_notes).as("system_notes");

/** The columns of a note that is still sealed. */
const SEALED_NOTE = [
  "id",
  "entityId",
  "type",
  "note",
  "systemName",
  "created",
] as const;

const noteRowsStatementWhere = (
  where: readonly Condition[],
): RowsStatement<SystemNoteRow> =>
  typedSql<RowsStatement<SystemNoteRow>>(
    notes()
      .where(() => where)
      .orderBy((note) => [note.entityId, note.id])
      .pick(...SEALED_NOTE),
  );

/** The still-sealed rows matching a WHERE body, oldest first per record. Shared
 *  by every read so the column list and the ordering live in one place. */
const noteRowsWhere = (where: readonly Condition[]): Promise<SystemNoteRow[]> =>
  readRows<SystemNoteRow>(noteRowsStatementWhere(where));

/** Typed statement for the sealed notes of one or more records of one kind. */
const noteRowsStatement = (
  entity: NoteEntity,
  ids: number[],
): RowsStatement<SystemNoteRow> =>
  noteRowsStatementWhere(noteTargets.whereMany(entity, ids));

/**
 * The still-sealed rows for several records of one kind, oldest first. This
 * read is cheap and needs no key material. A caller can check whether any
 * notes exist before unwrapping the owner private key to open them.
 */
export const getNoteRows = (
  entity: NoteEntity,
  ids: number[],
): Promise<SystemNoteRow[]> =>
  noteRowsWhere(noteTargets.whereMany(entity, ids));

/** All of one record's notes, opened up, oldest first. One record is a list of
 *  one, so it is asked for the same way several are. */
export const getNotesFor = async (
  target: NoteTarget,
  privateKey: CryptoKey,
): Promise<SystemNote[]> =>
  openNotes(await getNoteRows(target.kind, [target.id]), privateKey);

const openPageNotes = async (rows: SystemNoteRow[], key: CryptoKey) => {
  const loaded = await openNotes(rows, key);
  await addNoteImageUrls(loaded);
  return loaded;
};

/** Content editors lack the owner key. Do not request their note rows. */
export const recordNotesPart = (
  entity: NoteEntity,
  id: number,
  key: CryptoKey | null,
) =>
  key
    ? projectPageRows(noteRowsStatement(entity, [id]), (rows) =>
        openPageNotes(rows, key),
      )
    : knownPart<SystemNote[]>([]);

export const attendeeNotesPart = (
  attendeeIds: number[],
  getPrivateKey: () => Promise<CryptoKey>,
) =>
  projectPageRows(
    attendeeIds.length ? noteRowsStatement("attendee", attendeeIds) : null,
    async (rows) =>
      rows.length ? openPageNotes(rows, await getPrivateKey()) : [],
  );

/** Keep one sealed contact per person, even for several notes or bookings. */
export const listingNotesPart = (
  listingId: number,
  getPrivateKey: () => Promise<CryptoKey>,
) => {
  const where = noteTargets.whereChosenBy(
    "attendee",
    attendeeIdsOnListing(listingId),
  );
  const sealed = pageRows(noteRowsStatementWhere(where));
  const ids = notes()
    .where(() => where)
    .values((note) => note.entityId);
  const contacts = pageRows(
    from(tables.attendees)
      .where((attendee) => inQuery(attendee.id, ids))
      .pick("id", "piiBlob"),
  );
  return combinePageParts({ contacts, sealed }, async (data) => {
    if (!data.sealed.length)
      return { noteNames: new Map<number, string>(), systemNotes: [] };
    const key = await getPrivateKey();
    const [systemNotes, noteNames] = await Promise.all([
      openPageNotes(data.sealed, key),
      attendeeNames(data.contacts, key),
    ]);
    return { noteNames, systemNotes };
  });
};

/** One note, tied to the record it has to belong to, so a stray id cannot
 *  reach another record's note. */
const noteOfTarget = (target: NoteTarget, noteId: number): Condition[] =>
  noteTargets.whereAlso(target, "id", noteId);

/** One record's note, opened up, or null when it is not that record's. */
export const getNote = async (
  target: NoteTarget,
  noteId: number,
  privateKey: CryptoKey,
): Promise<SystemNote | null> => {
  const row = await readOneRow<SystemNoteRow>(
    notes()
      .where(() => noteOfTarget(target, noteId))
      .limit(1)
      .pick(...SEALED_NOTE),
  );
  return row ? openNote(row, privateKey) : null;
};

/**
 * Delete notes, tied to their record so a stray id cannot reach another's. They
 * go in one batch: several stale notes cost one round trip, not one each.
 */
export const deleteNotes = async (
  target: NoteTarget,
  noteIds: number[],
): Promise<boolean> => {
  if (noteIds.length === 0) return false;
  const statements = noteIds.map((noteId) =>
    deleteFrom(tables.system_notes).where(() => noteOfTarget(target, noteId)),
  );
  const results = await executeBatchWithResults(statements);
  return results.some((result) => result.rowsAffected > 0);
};

/** Delete the notes of records chosen by a subquery — for a delete path that
 *  clears a record's dependent rows in one batch. */
export const noteDeleteStatement = (
  entity: NoteEntity,
  idsQuery: SqlStatement,
): SqlStatement =>
  deleteFrom(tables.system_notes).where(() =>
    noteTargets.whereChosenBy(entity, idsQuery),
  );
