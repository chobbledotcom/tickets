/**
 * Reading attendee answers.
 *
 * Batch and single-attendee reads serve both the choice-only summaries and
 * the owner-key-decrypted free-text table cells.
 */

import { decryptWithOwnerKey } from "#crypto/hybrid.ts";
import type { OwnerKeyEncrypted } from "#crypto/sealed.ts";
import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { queryAll } from "#db/client.ts";
import { type PagePart, projectPageRows, readPage } from "#db/fill-together.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import type { ListsByIds } from "#db/query.ts";
import type {
  AnswerBookingColumns,
  QuestionWithAnswers,
} from "#db/question-types.ts";
import { changedAnswersPart } from "#db/questions/attendee-answers/at-booking.ts";
import {
  type OwnerKeyReader,
  openOwnerAnswerRowsWith,
} from "#db/questions/attendee-answers/owner-text.ts";
import {
  asksEachLine,
  type StoredLineAnswer,
  storedLineSlotOf,
} from "#db/questions/line-answers.ts";
import { getQuestionsWithListingIds } from "#db/questions/queries.ts";
import { readRows } from "#db/read.ts";
import { equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlList,
  sqlLiteral,
  sqlName,
  typedSql,
} from "#db/sql.ts";
import { groupToMap, mapParallel } from "#fp";
import { groupToNestedMap } from "#shared/nested-map.ts";

/** Group `(attendee_id, answer_id)` rows into an attendee → answer-ids map. */
const choiceAnswerMapFromRows = groupToMap(
  (r: { attendee_id: number; answer_id: number }) => r.attendee_id,
  (r) => r.answer_id,
);

/** Load `attendee_answers` rows for a set of attendees, restricted to rows where
 * `column` is set (non-null). The two batch readers (choice ids, decrypted
 * free-text) share this one query. */
const selectAttendeeAnswerRows = <R>(
  attendeeIds: number[],
  column: string,
  selectColumns: SqlStatement,
  join: SqlStatement = sql``,
) =>
  attendeeIds.length
    ? typedSql<RowsStatement<R>>(
        sql`SELECT ${selectColumns}
       FROM attendee_answers AS attendee_answer
       ${join}
      WHERE ${sqlName(`attendee_answer.${column}`)} IS NOT NULL
        AND attendee_answer.booking_row_id IS NULL
        AND attendee_answer.attendee_id IN (${sqlList(attendeeIds)})`,
      )
    : null;

const choiceAnswersPart = (attendeeIds: number[]) =>
  projectPageRows(
    selectAttendeeAnswerRows<{ attendee_id: number; answer_id: number }>(
      attendeeIds,
      "answer_id",
      sql`attendee_answer.attendee_id, attendee_answer.answer_id`,
    ),
    choiceAnswerMapFromRows,
  );

/** Registration emails need the answers that this request just saved. */
export const choiceAnswerIdsPrimary: ListsByIds = (ids) =>
  runWithPrimaryReads(() => getAttendeeAnswersBatch(ids, { texts: false }));

/**
 * Attendee → chosen-answer-ids map for every real (`kind = 'attendee'`)
 * attendee booked onto one listing, scoped in SQL rather than by a per-attendee
 * id list. Choice ids are plaintext, so this needs no key material — the
 * Overview's answer summary counts them without decrypting any free text.
 */
export const getListingChoiceAnswerMap = async (
  listingId: number,
): Promise<Map<number, number[]>> => {
  const rows = await queryAll<{ attendee_id: number; answer_id: number }>(
    sql`SELECT attendee_answer.attendee_id, attendee_answer.answer_id
       FROM attendee_answers AS attendee_answer
      WHERE attendee_answer.answer_id IS NOT NULL
        AND attendee_answer.attendee_id IN (
          SELECT listingAttendee.attendee_id
            FROM listing_attendees AS listingAttendee
            JOIN attendees AS attendee
              ON attendee.id = listingAttendee.attendee_id
           WHERE listingAttendee.listing_id = ${listingId} AND attendee.kind = ${sqlLiteral(ATTENDEE_KIND)})`,
  );
  return choiceAnswerMapFromRows(rows);
};

/** Row shape for a free-text answer joined onto its encrypted string. */
type TextAnswerRow = {
  attendee_id: number;
  encrypted_text: OwnerKeyEncrypted;
  question_id: number;
};

/** Decrypted free-text answers for several attendees: attendeeId → (questionId
 * → text). Needs the owner private key, so callers must opt in deliberately. */
const textAnswersPart = (attendeeIds: number[], privateKey: CryptoKey) =>
  projectPageRows(
    selectAttendeeAnswerRows<TextAnswerRow>(
      attendeeIds,
      "question_id",
      sql`attendee_answer.attendee_id, attendee_answer.question_id, string.encrypted_text`,
      sql`JOIN strings AS string ON string.id = attendee_answer.string_id`,
    ),
    (rows) => openTextAnswers(rows, privateKey),
  );

const openTextAnswers = async (
  rows: TextAnswerRow[],
  privateKey: CryptoKey,
) => {
  // Decrypt in parallel, then group by attendee into questionId→text maps.
  const decrypted = await mapParallel(async (row: TextAnswerRow) => ({
    attendeeId: row.attendee_id,
    questionId: row.question_id,
    text: await decryptWithOwnerKey(row.encrypted_text, privateKey),
  }))(rows);
  return groupToNestedMap(
    (d: (typeof decrypted)[number]) => d.attendeeId,
    (d) => [d.questionId, d.text] as const,
  )(decrypted);
};

/** Choice answer ids plus, when requested, decrypted free-text answers. */
export type AttendeeAnswersBatch = {
  answerIds: Map<number, number[]>;
  textAnswers: Map<number, Map<number, string>>;
};

/** Whether {@link getAttendeeAnswersBatch} also fetches and decrypts free-text
 * answer strings. Pass `{ texts: false }` for choice-only contexts (the edit
 * form loads text itself, and the count summary cannot show free text). Pass
 * `{ texts: true, privateKey }` for tables and CSVs that show attendee text. */
export type BatchTextOption =
  | { texts: false }
  | { texts: true; privateKey: CryptoKey };

/** Get answers for multiple attendees in a single query. */
export function getAttendeeAnswersBatch(
  attendeeIds: number[],
  option: { texts: false },
): Promise<Map<number, number[]>>;
export function getAttendeeAnswersBatch(
  attendeeIds: number[],
  option: { texts: true; privateKey: CryptoKey },
): Promise<AttendeeAnswersBatch>;
export async function getAttendeeAnswersBatch(
  attendeeIds: number[],
  option: BatchTextOption,
): Promise<Map<number, number[]> | AttendeeAnswersBatch> {
  const answerIds = choiceAnswersPart(attendeeIds);
  if (!option.texts) return (await readPage({ answerIds })).answerIds;
  return readPage({
    answerIds,
    textAnswers: textAnswersPart(attendeeIds, option.privateKey),
  });
}

/** Questions across a set of listings plus each attendee's selected answers —
 * the shape the attendee table, calendar, groups and edit form all render. */
export type AttendeeQuestionData = {
  questions: QuestionWithAnswers[];
  attendeeAnswerMap: Map<number, number[]>;
  /** attendeeId → (questionId → decrypted free-text answer). Present only when
   * the loader was asked to include text answers. Absent or empty otherwise. */
  textAnswerMap?: Map<number, Map<number, string>>;
  /** The attendees whose answers changed since booking. Present only when the
   * loader feeds the answers cells, which mark a changed answer. */
  changedAttendeeIds?: ReadonlySet<number>;
  /** attendeeId → the line and ticket answers on the loaded listings' booking
   * rows, in line and ticket order. Present with the free-text answers. */
  lineAnswerMap?: Map<number, LineAnswer[]>;
  /** questionId → listing ids assigned to the question. Present when loaded
   * across multiple listings, so CSV ticket columns scope to assigned rows. */
  questionListingMap?: Map<number, number[]>;
};

/** Loads the questions of these listings with the answers of these
 * attendees, or gives `undefined` when there is nothing to show. */
type QuestionDataLoader = (
  listingIds: number[],
  attendeeIds: number[],
  privateKey?: CryptoKey,
) => Promise<AttendeeQuestionData | undefined>;

type AssignedQuestions = Pick<
  AttendeeQuestionData,
  "questions" | "questionListingMap"
>;

type QuestionRead<Result> = (
  assigned: AssignedQuestions,
  ...scope: Parameters<QuestionDataLoader>
) => Result;

/** The table marks changes even when it does not show the answer text. */
export const questionDataPart: QuestionRead<
  PagePart<AttendeeQuestionData | undefined>
> = (assigned, listingIds, attendeeIds, privateKey) => {
  if (!assigned.questions.length) return { reads: [], rows: () => undefined };
  const choices = choiceAnswersPart(attendeeIds);
  const changes = changedAnswersPart(attendeeIds);
  const reads = [...choices.reads, ...changes.reads];
  const rows = () => ({
    ...assigned,
    attendeeAnswerMap: choices.rows(),
    changedAttendeeIds: changes.rows(),
  });
  if (!privateKey) return { reads, rows };
  const texts = textAnswersPart(attendeeIds, privateKey);
  const lines = lineAnswersPart(
    assigned.questions.some(asksEachLine) ? attendeeIds : [],
    listingIds,
    privateKey,
  );
  return {
    reads: [...reads, ...texts.reads, ...lines.reads],
    rows: async () => {
      const [textAnswerMap, lineAnswerMap] = await Promise.all([
        texts.rows(),
        lines.rows(),
      ]);
      return { ...rows(), lineAnswerMap, textAnswerMap };
    },
  };
};

export const answeredQuestionData: QuestionRead<
  ReturnType<QuestionDataLoader>
> = async (assigned, listingIds, attendeeIds, privateKey) => {
  const data = questionDataPart(assigned, listingIds, attendeeIds, privateKey);
  return (await readPage({ data })).data;
};

/**
 * Load the questions for a set of listings together with each attendee's chosen
 * answers. Returns `undefined` when there is nothing to render (no listings,
 * no attendees, or no assigned questions). Callers can skip the answers UI
 * without an extra emptiness check.
 */
export const loadAttendeeQuestionData: QuestionDataLoader = async (
  listingIds,
  attendeeIds,
  privateKey,
) => {
  if (attendeeIds.length === 0 || listingIds.length === 0) return;
  return answeredQuestionData(
    await getQuestionsWithListingIds(listingIds),
    listingIds,
    attendeeIds,
    privateKey,
  );
};

/** Free-text answers keyed by question id, as a list of answers. */
export const textAnswersOf = (
  texts: ReadonlyMap<number, string>,
): { questionId: number; text: string }[] =>
  [...texts].map(([questionId, text]) => ({ questionId, text }));

/** Get free-text answers for one attendee, decrypted for owner/admin edit. */
export const getAttendeeTextAnswers = async (
  attendeeId: number,
  privateKey: CryptoKey,
): Promise<Map<number, string>> =>
  (
    await readPage({ texts: textAnswersPart([attendeeId], privateKey) })
  ).texts.get(attendeeId) ?? new Map();

/** One answer for one ticket of one booking line, with the line's booked
 * quantity. A ticket at or above the quantity is no longer booked. */
export type LineAnswer = StoredLineAnswer & {
  questionId: number;
  text: string;
};

type LineAnswerRow = AnswerBookingColumns & {
  encrypted_text: OwnerKeyEncrypted;
  quantity: number;
  question_id: number;
  unit_index: number;
};

/** The line answers that `where` picks, decrypted for the owner, in the
 * owner's question order, then by line, then by ticket. */
const lineAnswersStatement = (where: SqlStatement) =>
  typedSql<RowsStatement<LineAnswerRow & { attendee_id: number }>>(
    sql`SELECT attendee_answer.attendee_id, line.listing_id,
         line.parent_listing_id, line.package_group_id, line.quantity,
         line.start_at, attendee_answer.question_id, attendee_answer.unit_index,
         string.encrypted_text
       FROM attendee_answers AS attendee_answer
       INNER JOIN listing_attendees AS line
         ON line.id = attendee_answer.booking_row_id
       INNER JOIN strings AS string ON string.id = attendee_answer.string_id
       LEFT JOIN questions AS question ON question.id = attendee_answer.question_id
      WHERE ${where}
      ORDER BY question.id IS NULL, question.sort_order,
        attendee_answer.question_id, line.id, attendee_answer.unit_index`,
  );

const openLineAnswers = openOwnerAnswerRowsWith(
  async (row: LineAnswerRow & { attendee_id: number }, readFreeText) => ({
    attendeeId: row.attendee_id,
    ...storedLineSlotOf(row),
    questionId: row.question_id,
    text: await readFreeText(row.encrypted_text),
    unit: row.unit_index,
  }),
);

/** The attendee's answers for each line and ticket, decrypted for the owner,
 * in the owner's question order, then by line, then by ticket. */
export const getAttendeeLineAnswers = async (
  attendeeId: number,
  privateKey: OwnerKeyReader,
): Promise<LineAnswer[]> => {
  const where = sql`attendee_answer.attendee_id = ${attendeeId}`;
  return openLineAnswers(
    await readRows(lineAnswersStatement(where)),
    privateKey,
  );
};

const lineAnswersPart = (
  attendeeIds: number[],
  listingIds: number[],
  privateKey: CryptoKey,
) =>
  projectPageRows(
    attendeeIds.length
      ? lineAnswersStatement(
          sql`attendee_answer.attendee_id IN (${sqlList(attendeeIds)})
           AND line.listing_id IN (${sqlList(listingIds)})`,
        )
      : null,
    async (rows) =>
      Map.groupBy(
        await openLineAnswers(rows, () => Promise.resolve(privateKey)),
        ({ attendeeId }) => attendeeId,
      ),
  );

/** Get attendee answers mapped by question ID.
 * Returns Map<questionId, { answerId, answerText }> for a single attendee. */
export const getAttendeeAnswersByQuestion = async (
  attendeeId: number,
): Promise<Map<number, { answerId: number; answerText: string }>> => {
  const rows = await readRows(
    from(tables.attendee_answers)
      .join("choice", tables.answers, (given) =>
        equal(given.choice.id, given.answerId),
      )
      .where({ attendeeId })
      .select((given) => ({
        answerId: given.choice.id,
        answerText: given.choice.text,
        questionId: given.choice.questionId,
      })),
  );
  return new Map(
    rows.map(({ answerId, answerText, questionId }) => [
      questionId,
      { answerId, answerText },
    ]),
  );
};
