/**
 * Saving attendee answers.
 *
 * Each attendee's chosen answer ids and free-text strings are written in one
 * atomic batch. The old booking answers go first, so the string count
 * trigger fires before the strings are recreated.
 */

import { attendeeByToken } from "#db/attendees/create-batch.ts";
import { executeBatch, type TxScope } from "#db/client.ts";
import type {
  AnswerRowIdentity,
  BookingAnswers,
  LineTextAnswer,
  TextAnswer,
} from "#db/question-types.ts";
import {
  type AnswerKey,
  answerKey,
  lineSlotOf,
} from "#db/questions/line-answers.ts";
import {
  internWriteStatements,
  type PreparedStringRow,
  prepareStringRows,
} from "#db/questions/strings.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlSlot, type SqlStatement, sql, sqlRows } from "#db/sql.ts";
import { deleteFrom } from "#db/write.ts";
import { requiredMapValue } from "#fp";

/** Edits target booked rows only. Merge also carries answers on held rows
 * whose quantity is now zero. */
export type AttendeeLineAnswerWrite = LineTextAnswer &
  AnswerRowIdentity & {
    bookedOnly?: true;
  };

/** The question, booking row and ticket that the write targets. */
export type LineAnswerWriteKey = `${AnswerKey}:${number | ""}`;

export const lineAnswerWriteKey = (
  answer: AttendeeLineAnswerWrite,
): LineAnswerWriteKey =>
  `${answerKey(answer.questionId, answer)}:${answer.bookingPackageGroupId ?? ""}`;
export type AttendeeAnswerSet = {
  answerIds: number[];
  /** Free text for one line or ticket. An empty text clears that exact answer. */
  lineAnswers?: AttendeeLineAnswerWrite[];
  /** Booking question ids to replace. Absent replaces the whole booking set. */
  replaceBookingAnswers?: number[];
  textAnswers?: TextAnswer[];
};

const normalizeAnswerSet = (
  answerIdsOrSet: number[] | AttendeeAnswerSet,
): AttendeeAnswerSet =>
  Array.isArray(answerIdsOrSet)
    ? { answerIds: answerIdsOrSet }
    : answerIdsOrSet;

const arrayOrEmpty = <T>(value: T[] | undefined): T[] =>
  value === undefined ? [] : value;

const dedupeByQuestion = <T extends { questionId: number }>(
  answers: T[],
): T[] => {
  const answerByQuestion = new Map<number, T>();
  for (const answer of answers) {
    answerByQuestion.set(answer.questionId, answer);
  }
  return [...answerByQuestion.values()];
};

/** One answer for each write key: a repeat keeps the last. */
const dedupeByWriteKey = (
  answers: AttendeeLineAnswerWrite[],
): AttendeeLineAnswerWrite[] => [
  ...new Map(
    answers.map((answer) => [lineAnswerWriteKey(answer), answer]),
  ).values(),
];

type NormalizedAnswerSet = AttendeeAnswerSet & {
  lineAnswers: AttendeeLineAnswerWrite[];
  textAnswers: TextAnswer[];
};

/** An answer save with all caller-side work done: the sets normalized and the
 * free text encrypted and blind-indexed. The write itself is then plain
 * statements that a transaction or batch can carry. */
export type PreparedAnswerSave = {
  normalized: Map<number, NormalizedAnswerSet>;
  preparedStringRows: PreparedStringRow[];
};

/** The attendee an answer row belongs to, as the statements bind it. The
 * standalone save binds real attendee ids. The reservation boundary resolves
 * its one attendee from the ticket token the booking batch itself inserts, so
 * the statements need no attendee id before the batch runs. */
type AttendeeRef = {
  /** The attendee_id value of one row. */
  idOf: (attendeeId: number) => SqlSlot;
  /** The delete that clears all or selected previous booking answers. */
  delete: (attendeeIds: number[], questionIds?: number[]) => SqlStatement;
};

const idsRef: AttendeeRef = {
  delete: (attendeeIds, questionIds) =>
    deleteFrom(tables.attendee_answers).where({
      attendeeId: attendeeIds,
      bookingRowId: null,
      ...(questionIds === undefined ? {} : { questionId: questionIds }),
    }),
  idOf: (attendeeId) => attendeeId,
};

/** The reservation boundary's attendee: the row the batch itself inserts,
 * found by token. The answer map carries a placeholder id it never binds. */
const bookedRef = (tokenIndex: string): AttendeeRef => {
  const attendee = attendeeByToken(tokenIndex);
  return {
    delete: () =>
      deleteFrom(tables.attendee_answers).where({
        attendeeId: attendee,
        bookingRowId: null,
      }),
    idOf: () => attendee,
  };
};

/** One multi-row INSERT into attendee_answers: every row holds the attendee
 * first, then its own column values (a bound value, or the subquery that
 * finds a prepared text's string id by its blind index). */
const answerRowsInsert = <Row extends { attendeeId: number }>(
  ref: AttendeeRef,
  columns: SqlStatement,
  rows: readonly Row[],
  rowValues: (row: Row) => SqlSlot[],
  afterValues: SqlStatement,
): SqlStatement =>
  sql`WITH selected(${columns}) AS (
        VALUES ${sqlRows(
          rows.map((row) => [ref.idOf(row.attendeeId), ...rowValues(row)]),
        )}
      ) ${afterValues}`;

/** Adds the insert for these rows, or nothing when there are none. */
const pushAnswerRows = <Row extends { attendeeId: number }>(
  statements: SqlStatement[],
  ref: AttendeeRef,
  insert: {
    columns: SqlStatement;
    rows: readonly Row[];
    rowValues: (row: Row) => SqlSlot[];
    afterValues: SqlStatement;
  },
): void => {
  if (insert.rows.length === 0) return;
  statements.push(
    answerRowsInsert(
      ref,
      insert.columns,
      insert.rows,
      insert.rowValues,
      insert.afterValues,
    ),
  );
};

const attendeeRows = <Row extends object>(
  normalized: Map<number, NormalizedAnswerSet>,
  rowsOf: (set: NormalizedAnswerSet) => Row[],
) =>
  [...normalized].flatMap(([attendeeId, set]) =>
    rowsOf(set).map((row) => ({ attendeeId, ...row })),
  );

const stringIdOf = (textIndex: string): SqlStatement =>
  sql`(SELECT id FROM strings WHERE text_index = ${textIndex})`;

/** Each write joins by booking path and, when given, by the row's start date.
 * Omitted answers, including those for tickets no longer booked, stay stored. */
const lineAnswerStatements = (
  normalized: Map<number, NormalizedAnswerSet>,
  ref: AttendeeRef,
  textIndexByText: Map<string, string>,
): SqlStatement[] => {
  const rows = attendeeRows(normalized, (set) =>
    set.lineAnswers.map((answer) => ({
      ...lineSlotOf(answer),
      bookedOnly: answer.bookedOnly ? 1 : 0,
      exactPackage: answer.bookingPackageGroupId ?? null,
      pinned: answer.startAt !== undefined,
      questionId: answer.questionId,
      startAt: answer.startAt ?? null,
      textIndex:
        answer.text === ""
          ? null
          : requiredMapValue(textIndexByText, answer.text),
      unit: answer.unit,
    })),
  );
  const fromLine = sql`FROM selected
    INNER JOIN questions AS question ON question.id = selected.question_id
    INNER JOIN listing_attendees AS line
      ON line.attendee_id = selected.attendee_id
      AND line.listing_id = selected.listing_id
      AND line.parent_listing_id = selected.parent_listing_id
      AND CASE WHEN selected.exact_package IS NOT NULL
        THEN line.package_group_id = selected.exact_package
        ELSE selected.parent_listing_id != 0 OR line.package_group_id = selected.package_group_id
      END
      AND (selected.start_pinned = 0 OR line.start_at IS selected.start_at)
      AND (selected.booked_only = 0 OR line.quantity > selected.unit_index)`;
  const columns = sql`attendee_id, question_id, listing_id, parent_listing_id,
    package_group_id, unit_index, string_id, start_pinned, start_at,
    exact_package, booked_only`;
  const rowValues = (row: (typeof rows)[number]): SqlSlot[] => [
    row.questionId,
    row.listingId,
    row.parentListingId,
    row.packageGroupId,
    row.unit,
    row.textIndex === null ? null : stringIdOf(row.textIndex),
    row.pinned ? 1 : 0,
    row.startAt,
    row.exactPackage,
    row.bookedOnly,
  ];
  const statements: SqlStatement[] = [];
  pushAnswerRows(statements, ref, {
    afterValues: sql`DELETE FROM attendee_answers
      WHERE (attendee_id, question_id, booking_row_id, unit_index) IN (
        SELECT selected.attendee_id, selected.question_id, line.id, selected.unit_index
        ${fromLine}
      )`,
    columns,
    rows: rows.filter((row) => row.textIndex === null),
    rowValues,
  });
  pushAnswerRows(statements, ref, {
    afterValues: sql`INSERT INTO attendee_answers
          (attendee_id, question_id, string_id, booking_row_id, unit_index)
        SELECT selected.attendee_id, selected.question_id, selected.string_id,
          line.id, selected.unit_index
        ${fromLine}
        WHERE true
        ON CONFLICT (attendee_id, question_id, booking_row_id, unit_index)
          WHERE booking_row_id IS NOT NULL
        DO UPDATE SET string_id = excluded.string_id`,
    columns,
    rows: rows.filter((row) => row.textIndex !== null),
    rowValues,
  });
  return statements;
};

/** The deletes of the previous booking answers. A set that names its
 * questions clears only those, and an empty list clears none. Every other
 * set clears all of them in one delete. */
const bookingAnswerDeletes = (
  normalized: Map<number, NormalizedAnswerSet>,
  ref: AttendeeRef,
): SqlStatement[] => {
  const sets = [...normalized];
  const replaceAll = sets
    .filter(([, set]) => set.replaceBookingAnswers === undefined)
    .map(([attendeeId]) => attendeeId);
  const named = sets.flatMap(([attendeeId, set]) => {
    const questionIds = set.replaceBookingAnswers;
    return questionIds === undefined || questionIds.length === 0
      ? []
      : [ref.delete([attendeeId], questionIds)];
  });
  return replaceAll.length > 0 ? [...named, ref.delete(replaceAll)] : named;
};

/** The whole save as plain statements: delete the attendees' previous answers,
 * intern the prepared free-text strings, then re-insert the surviving choices
 * and texts. Deleted answers and questions drop out through the SQL joins, so
 * one deleted between checkout and finalize is skipped rather than orphaned.
 * A prepared text answer binds its blind index and resolves the string id
 * inside the insert, in the same boundary that interned it. */
const answerSaveStatements = (
  { normalized, preparedStringRows }: PreparedAnswerSave,
  ref: AttendeeRef,
  alongside: readonly SqlStatement[] = [],
): SqlStatement[] => {
  const statements = bookingAnswerDeletes(normalized, ref);
  if (preparedStringRows.length > 0) {
    statements.push(...internWriteStatements(preparedStringRows));
  }
  const choiceRows = attendeeRows(normalized, (set) =>
    set.answerIds.map((answerId, position) => ({ answerId, position })),
  );
  pushAnswerRows(statements, ref, {
    // Last answer per question wins: the row numbers rank each question's
    // answers by position, descending, and only the first survives.
    afterValues: sql`, ranked AS (
        SELECT selected.attendee_id, selected.answer_id, answer.question_id,
          ROW_NUMBER() OVER (
            PARTITION BY selected.attendee_id, answer.question_id
            ORDER BY selected.position DESC
          ) AS choice_order
        FROM selected
        INNER JOIN answers AS answer ON answer.id = selected.answer_id
      )
      INSERT INTO attendee_answers (attendee_id, answer_id, question_id)
      SELECT attendee_id, answer_id, question_id
      FROM ranked
      WHERE choice_order = 1`,
    columns: sql`attendee_id, answer_id, position`,
    rows: choiceRows,
    rowValues: (row) => [row.answerId, row.position],
  });
  const textIndexByText = new Map(
    preparedStringRows.map((row) => [row.text, row.textIndex]),
  );
  const textRows = attendeeRows(normalized, (set) => set.textAnswers);
  pushAnswerRows(statements, ref, {
    // The questions join drops a question deleted between checkout and
    // finalize instead of inserting an orphan row.
    afterValues: sql`INSERT INTO attendee_answers (attendee_id, question_id, string_id)
        SELECT selected.attendee_id, selected.question_id, selected.string_id
        FROM selected
        INNER JOIN questions AS question ON question.id = selected.question_id`,
    columns: sql`attendee_id, question_id, string_id`,
    rows: textRows,
    rowValues: (row) => [
      row.questionId,
      stringIdOf(requiredMapValue(textIndexByText, row.text)),
    ],
  });
  return [
    ...statements,
    ...lineAnswerStatements(normalized, ref, textIndexByText),
    ...alongside,
  ];
};

/**
 * Repeated answers to a question collapse to the last. `alongside` runs after
 * the answers in the same write, even when there are no answers to save.
 *
 * The string rows are encrypted and indexed BEFORE the transaction opens. That
 * work is CPU-bound and would otherwise hold the SQLite writer open for nothing.
 */
export const prepareAttendeeAnswerSave = async (
  answersByAttendee: Map<number, number[] | AttendeeAnswerSet>,
): Promise<PreparedAnswerSave> => {
  const normalized = new Map<number, NormalizedAnswerSet>(
    [...answersByAttendee].map(([id, set]) => {
      const answerSet = normalizeAnswerSet(set);
      return [
        id,
        {
          ...answerSet,
          lineAnswers: dedupeByWriteKey(arrayOrEmpty(answerSet.lineAnswers)),
          textAnswers: dedupeByQuestion(arrayOrEmpty(answerSet.textAnswers)),
        },
      ];
    }),
  );
  const preparedStringRows = await prepareStringRows(
    [...normalized.values()].flatMap((set) => [
      ...set.textAnswers.map((answer) => answer.text),
      ...set.lineAnswers.flatMap(({ text }) => (text === "" ? [] : [text])),
    ]),
  );
  return { normalized, preparedStringRows };
};

/** Bind a prepared answer save onto one real attendee id. A save that must
 * ride a create transaction is prepared with a placeholder key first. This
 * rekeys each set onto the id the insert made. The prepared string
 * rows are reused as-is. Only the attendee key changes. */
export const bindPreparedSaveToAttendee = (
  prepared: PreparedAnswerSave,
  attendeeId: number,
): PreparedAnswerSave => ({
  ...prepared,
  normalized: new Map(
    [...prepared.normalized.values()].map((set) => [attendeeId, set]),
  ),
});

/** Run a prepared answer save on the caller's open transaction, so a caller
 *  that already holds one keeps its own atomicity. The save always writes
 *  something: the caller's guard rules out an empty save, and a save with
 *  attendees always emits its delete. */
export const saveAttendeeAnswersTx = async (
  tx: TxScope,
  prepared: PreparedAnswerSave,
  alongside: readonly SqlStatement[] = [],
): Promise<void> => {
  await tx.batch(answerSaveStatements(prepared, idsRef, alongside));
};

/** Prepared answers for a batch that already owns the booking-row writes. */
export const attendeeAnswerSaveStatements = (
  prepared: PreparedAnswerSave,
): SqlStatement[] => answerSaveStatements(prepared, idsRef);

/** Save answers in one atomic batch. Prepared text resolves to string ids
 * in the same batch that interns it. */
export const saveAttendeeAnswers = async (
  answersByAttendee: Map<number, number[] | AttendeeAnswerSet>,
  alongside: readonly SqlStatement[] = [],
): Promise<void> => {
  if (answersByAttendee.size === 0 && alongside.length === 0) return;
  const prepared = await prepareAttendeeAnswerSave(answersByAttendee);
  await executeBatch(answerSaveStatements(prepared, idsRef, alongside));
};

/** The save's statements for a reservation boundary: the one attendee is
 * resolved from the ticket token the booking batch itself inserts, so the
 * answer rows commit in the same atomic batch as the booking. The answer map
 * carries one placeholder-keyed set. */
export const bookedAnswerSaveStatements = (
  prepared: PreparedAnswerSave,
  tokenIndex: string,
): SqlStatement[] => answerSaveStatements(prepared, bookedRef(tokenIndex));

/** One booked line: an attendee paired with one listing they are booked into.
 * The per-listing answer maps are keyed by `String(listing.id)`. */
export type AttendeeListingEntry = {
  attendee: { id: number };
  listing: { id: number };
};

/** Adds one listing's answers to its attendee's set. A booking answer keeps
 * its last text. */
const addListingAnswers = (
  existing: AttendeeAnswerSet,
  added: BookingAnswers,
): void => {
  existing.answerIds.push(...added.answerIds);
  if (added.textAnswers.length > 0) {
    existing.textAnswers = dedupeByQuestion([
      ...arrayOrEmpty(existing.textAnswers),
      ...added.textAnswers,
    ]);
  }
};

/**
 * Reduce per-listing answer selections to one answer set per attendee. An
 * attendee booking several listings in the same submission accumulates every
 * listing's answers; listings with no answers contribute nothing. Repeated
 * text answers for one question keep the last value, matching the
 * single-answer-per-question invariant. `listingTextAnswers` is optional
 * because a choice-only save legitimately has no text answers.
 * Feeds the map straight into `saveAttendeeAnswers`.
 */
export const groupListingAnswerSets = (
  entries: AttendeeListingEntry[],
  listingAnswerIds: Record<string, number[]>,
  listingTextAnswers: Record<string, TextAnswer[]> = {},
): Map<number, AttendeeAnswerSet> => {
  const answersByAttendee = new Map<number, AttendeeAnswerSet>();
  for (const { attendee, listing } of entries) {
    const key = String(listing.id);
    const added: BookingAnswers = {
      answerIds: arrayOrEmpty(listingAnswerIds[key]),
      textAnswers: arrayOrEmpty(listingTextAnswers[key]),
    };
    if (Object.values(added).every((answers) => answers.length === 0)) continue;
    const saved = answersByAttendee.get(attendee.id);
    const existing = saved === undefined ? { answerIds: [] } : saved;
    addListingAnswers(existing, added);
    answersByAttendee.set(attendee.id, existing);
  }
  return answersByAttendee;
};

/** Adds an order's line answers to the set of its one attendee. */
export const withLineAnswers = (
  sets: Map<number, AttendeeAnswerSet>,
  attendeeId: number,
  lineAnswers: LineTextAnswer[],
): Map<number, AttendeeAnswerSet> => {
  if (lineAnswers.length === 0) return sets;
  const saved = sets.get(attendeeId);
  return new Map([
    ...sets,
    [
      attendeeId,
      { ...(saved === undefined ? { answerIds: [] } : saved), lineAnswers },
    ],
  ]);
};
