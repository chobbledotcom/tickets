/**
 * Reading and writing notes (the `system_notes` table).
 *
 * Every read and write names the record the notes are about, so one shape
 * serves every kind of record: see ./target.ts.
 */

import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { execute, executeBatchWithResults, type TxScope } from "#db/client.ts";
import { readOneRow, readRows } from "#db/read.ts";
import { type Condition, wholeCondition } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlLiteral,
  typedSql,
} from "#db/sql.ts";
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
export const noteRowsStatement = (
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

/**
 * The still-sealed rows for every real (`kind = 'attendee'`) attendee booked
 * onto one listing, oldest first. Chosen in SQL instead of by attendee id list.
 * Overview then avoids loading or binding every attendee row just to find the
 * few with notes.
 */
export const getNoteRowsForListing = (
  listingId: number,
): Promise<SystemNoteRow[]> =>
  noteRowsWhere(
    noteTargets.whereChosenBy(
      "attendee",
      sql`SELECT listingAttendee.attendee_id
              FROM listing_attendees AS listingAttendee
              JOIN attendees AS attendee ON attendee.id = listingAttendee.attendee_id
             WHERE listingAttendee.listing_id = ${listingId} AND attendee.kind = ${sqlLiteral(ATTENDEE_KIND)}`,
    ),
  );

/** All of one record's notes, opened up, oldest first. One record is a list of
 *  one, so it is asked for the same way several are. */
export const getNotesFor = async (
  target: NoteTarget,
  privateKey: CryptoKey,
): Promise<SystemNote[]> =>
  openNotes(await getNoteRows(target.kind, [target.id]), privateKey);

/** A "load the notes for <selector>" reader: takes the selector value and a way
 *  to get the owner private key, and answers with opened-up notes. */
type NotesLoader<A> = (
  selector: A,
  getPrivateKey: () => Promise<CryptoKey>,
) => Promise<SystemNote[]>;

/**
 * Build a loader from a row-fetcher. Fetches the still-sealed rows and unwraps
 * the owner private key only when at least one note exists. A note-free view
 * never pays for a key unwrap.
 */
const notesLoaderVia =
  <A>(fetchRows: (selector: A) => Promise<SystemNoteRow[]>): NotesLoader<A> =>
  async (selector, getPrivateKey) => {
    const rows = await fetchRows(selector);
    return rows.length === 0 ? [] : openNotes(rows, await getPrivateKey());
  };

/**
 * The notes of several attendees, oldest first, for an attendee-list view.
 * Answers with [] when none of them have notes.
 */
export const loadNotesForAttendees: NotesLoader<number[]> = notesLoaderVia(
  (attendeeIds) => getNoteRows("attendee", attendeeIds),
);

/**
 * The notes of every real attendee on one listing, oldest first — chosen in SQL
 * (see {@link getNoteRowsForListing}). Answers with [] when none have notes, so
 * a note-free listing's Overview skips the key unwrap.
 */
export const loadNotesForListing: NotesLoader<number> = notesLoaderVia(
  getNoteRowsForListing,
);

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
