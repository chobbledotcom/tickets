/**
 * Reading attendee answers.
 *
 * Batch and single-attendee reads serve both the choice-only summaries and
 * the owner-key-decrypted free-text table cells.
 */

import { decryptWithOwnerKey } from "#crypto/hybrid.ts";
import type { OwnerKeyEncrypted } from "#crypto/sealed.ts";
import { attendeeIdsOnListing } from "#db/attendees/booked-lines.ts";
import {
  combinePageParts,
  knownPart,
  type PagePart,
  projectPageRows,
  readPart,
} from "#db/fill-together.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import type { ListsByIds } from "#db/query.ts";
import {
  type AnswerBookingColumns,
  BOOKING_ANSWER_LEVELS,
  LINE_ANSWER_LEVELS,
  type QuestionWithAnswers,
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
import {
  assignedQuestionsPart,
  listingChoiceIds,
  listingFreeTextQuestionIds,
  listingQuestionAnswerIds,
} from "#db/questions/queries.ts";
import {
  equal,
  hasIdsToRead,
  type IdFilter,
  idFilterSql,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlName,
  typedSql,
} from "#db/sql.ts";
import { groupToMap, mapParallel } from "#fp";
import { groupToNestedMap } from "#shared/nested-map.ts";

/** Group `(attendee_id, answer_id)` rows into an attendee → answer-ids map. */
export const choiceAnswerMapFromRows = groupToMap(
  (r: { attendee_id: number; answer_id: number }) => r.attendee_id,
  (r) => r.answer_id,
);

/** Load `attendee_answers` rows for a set of attendees, restricted to rows where
 * `column` is set (non-null). The two batch readers (choice ids, decrypted
 * free-text) share this one query. */
const selectAttendeeAnswerRows = <R>(
  attendeeIds: IdFilter,
  column: "answer_id" | "question_id",
  allowedIds: IdFilter | undefined,
  selectColumns: SqlStatement,
  join: SqlStatement = sql``,
) => {
  if (
    !hasIdsToRead(attendeeIds) ||
    (allowedIds !== undefined && !hasIdsToRead(allowedIds))
  ) {
    return null;
  }
  const field = sqlName(`attendee_answer.${column}`);
  const selected = allowedIds
    ? sql`${field} IN (${idFilterSql(allowedIds)})`
    : sql`${field} IS NOT NULL`;
  return typedSql<RowsStatement<R>>(
    sql`SELECT ${selectColumns}
       FROM attendee_answers AS attendee_answer
       ${join}
      WHERE ${selected}
        AND attendee_answer.booking_row_id IS NULL
        AND attendee_answer.attendee_id IN (${idFilterSql(attendeeIds)})`,
  );
};

/** The chosen answers for these attendees and answer options. */
export const choiceAnswersForIdsPart = (
  attendeeIds: IdFilter,
  answerIds: IdFilter,
) =>
  projectPageRows(
    selectAttendeeAnswerRows<{ attendee_id: number; answer_id: number }>(
      attendeeIds,
      "answer_id",
      answerIds,
      sql`attendee_answer.attendee_id, attendee_answer.answer_id`,
    ),
    choiceAnswerMapFromRows,
  );

export const choiceAnswersPart = (
  attendeeIds: IdFilter,
  questions?: QuestionWithAnswers[],
) =>
  questions === undefined
    ? projectPageRows(
        selectAttendeeAnswerRows<{ attendee_id: number; answer_id: number }>(
          attendeeIds,
          "answer_id",
          undefined,
          sql`attendee_answer.attendee_id, attendee_answer.answer_id`,
        ),
        choiceAnswerMapFromRows,
      )
    : choiceAnswersForIdsPart(
        attendeeIds,
        questions.flatMap(({ answers }) => answers.map(({ id }) => id)),
      );

/** Registration emails need the answers that this request just saved. */
export const choiceAnswerIdsPrimary: ListsByIds = (ids) =>
  runWithPrimaryReads(() => readPart(choiceAnswersPart(ids)));

/** Only choices on this listing count. No free text or private key is needed. */
export const listingChoiceAnswersPart = (listingId: number) =>
  projectPageRows(
    typedSql<RowsStatement<{ attendee_id: number; answer_id: number }>>(
      sql`SELECT attendeeAnswer.attendee_id, attendeeAnswer.answer_id
          FROM attendee_answers AS attendeeAnswer
          WHERE attendeeAnswer.answer_id IN (${listingChoiceIds(listingId)})
            AND attendeeAnswer.attendee_id IN (${attendeeIdsOnListing(listingId)})`,
    ),
    choiceAnswerMapFromRows,
  );

/** Row shape for a free-text answer joined onto its encrypted string. */
type TextAnswerRow = {
  attendee_id: number;
  encrypted_text: OwnerKeyEncrypted;
  question_id: number;
};

/** Decrypted free-text answers for several attendees: attendeeId → (questionId
 * → text). Needs the owner private key, so callers must opt in deliberately. */
export const textAnswersPart = (
  attendeeIds: IdFilter,
  privateKey: CryptoKey,
  questionIds?: IdFilter,
) =>
  projectPageRows(
    selectAttendeeAnswerRows<TextAnswerRow>(
      attendeeIds,
      "question_id",
      questionIds,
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
  listingIds: IdFilter,
  attendeeIds: IdFilter,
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

const answerParts = (
  attendeeIds: IdFilter,
  listingIds: IdFilter,
  privateKey: CryptoKey | undefined,
  attendeeAnswerMap: PagePart<Map<number, number[]>>,
  lineQuestionIds: IdFilter,
  textQuestionIds: IdFilter,
) => ({
  attendeeAnswerMap,
  changedAttendeeIds: changedAnswersPart(attendeeIds),
  ...(privateKey
    ? {
        lineAnswerMap: lineAnswersPart(
          attendeeIds,
          listingIds,
          lineQuestionIds,
          privateKey,
        ),
        textAnswerMap: textAnswersPart(
          attendeeIds,
          privateKey,
          textQuestionIds,
        ),
      }
    : {}),
});

/** The table marks changes even when it does not show the answer text. */
export const questionDataPart: QuestionRead<
  PagePart<AttendeeQuestionData | undefined>
> = (assigned, listingIds, attendeeIds, privateKey) => {
  const { questions } = assigned;
  if (!questions.length) return knownPart(undefined);
  const parts = answerParts(
    attendeeIds,
    listingIds,
    privateKey,
    choiceAnswersPart(attendeeIds, questions),
    questions.filter(asksEachLine).map(({ id }) => id),
    questions.flatMap((q) =>
      q.displayType === "free_text" && !asksEachLine(q) ? [q.id] : [],
    ),
  );
  return combinePageParts(parts, (answers) => ({ ...assigned, ...answers }));
};

export const answeredQuestionData: QuestionRead<
  ReturnType<QuestionDataLoader>
> = (...args) => readPart(questionDataPart(...args));

/**
 * Load the questions for a set of listings together with each attendee's chosen
 * answers. Returns `undefined` when there is nothing to render (no listings,
 * no attendees, or no assigned questions). Callers can skip the answers UI
 * without an extra emptiness check.
 */
export const attendeeQuestionDataPart = (
  ...[listingIds, attendeeIds, privateKey]: Parameters<QuestionDataLoader>
): PagePart<AttendeeQuestionData | undefined> => {
  if (!hasIdsToRead(attendeeIds) || !hasIdsToRead(listingIds))
    return knownPart(undefined);
  return combinePageParts(
    {
      assigned: assignedQuestionsPart(listingIds),
      ...answerParts(
        attendeeIds,
        listingIds,
        privateKey,
        choiceAnswersForIdsPart(
          attendeeIds,
          listingQuestionAnswerIds(listingIds),
        ),
        listingFreeTextQuestionIds(listingIds, LINE_ANSWER_LEVELS),
        listingFreeTextQuestionIds(listingIds, BOOKING_ANSWER_LEVELS),
      ),
    },
    ({ assigned, ...answers }) =>
      assigned.questions.length ? { ...assigned, ...answers } : undefined,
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
): Promise<Map<number, string>> => {
  const texts = await readPart(textAnswersPart([attendeeId], privateKey));
  return texts.get(attendeeId) ?? new Map();
};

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
export const attendeeLineAnswersPart = (
  attendeeId: number,
  privateKey: OwnerKeyReader,
): PagePart<LineAnswer[]> =>
  projectPageRows(
    lineAnswersStatement(sql`attendee_answer.attendee_id = ${attendeeId}`),
    (rows) => openLineAnswers(rows, privateKey),
  );

export const getAttendeeLineAnswers = (
  attendeeId: number,
  privateKey: OwnerKeyReader,
) => readPart(attendeeLineAnswersPart(attendeeId, privateKey));

export const lineAnswersPart = (
  attendeeIds: IdFilter,
  listingIds: IdFilter,
  questionIds: IdFilter,
  privateKey: CryptoKey,
) =>
  projectPageRows(
    hasIdsToRead(attendeeIds) && hasIdsToRead(questionIds)
      ? lineAnswersStatement(
          sql`attendee_answer.attendee_id IN (${idFilterSql(attendeeIds)})
           AND attendee_answer.question_id IN (${idFilterSql(questionIds)})
           AND line.listing_id IN (${idFilterSql(listingIds)})`,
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
export const attendeeAnswersByQuestionPart = (attendeeId: number) =>
  projectPageRows(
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
    (rows) =>
      new Map(
        rows.map(({ answerId, answerText, questionId }) => [
          questionId,
          { answerId, answerText },
        ]),
      ),
  );

export const getAttendeeAnswersByQuestion = (attendeeId: number) =>
  readPart(attendeeAnswersByQuestionPart(attendeeId));
