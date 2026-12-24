/**
 * Read queries and listing-assignment mutations for custom questions.
 *
 * Question + answer rows are joined and grouped into {@link QuestionWithAnswers}
 * records. Listing-question membership is written here too. Display order
 * always comes from the question's own sort_order.
 */

import {
  pageIds,
  pageRows,
  projectPageRows,
  readPage,
  readPart,
} from "#db/fill-together.ts";
import { linkTableSide } from "#db/link-table.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import type {
  Answer,
  QuestionAnswerLevel,
  QuestionWithAnswers,
  QuestionWithAnswerTotals,
} from "#db/question-types.ts";
import { readRows } from "#db/read.ts";
import { namesByIdsPart } from "#db/record-table.ts";
import { onReplicaAndPrimary } from "#db/replica-or-primary.ts";
import {
  among,
  and,
  type Counted,
  countAll,
  type Expr,
  equal,
  inQuery,
  literal,
  not,
  notEqual,
  or,
  type ValuesStatement,
  valued,
  when,
} from "#db/select/expression.ts";
import { from, via } from "#db/select/query.ts";
import type { Node, NodeOf, Out, Query, Selection } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { filter, map, mapNotNullish } from "#fp";
import { mapGroupedRows } from "#shared/fp-records.ts";
import { requireValue } from "#shared/required-value.ts";

/** Direct question-to-listing assignments, viewed from either side. */
export const questionListings = linkTableSide(
  tables.listing_questions,
  "questionId",
  "listingId",
);
export const listingQuestions = linkTableSide(
  tables.listing_questions,
  "listingId",
  "questionId",
);

/** Every question with its answers. A question with no answer stays. */
const questionsWithAnswers = () =>
  from(tables.questions, {
    answer: via(tables.answers, "question").optional(),
  });

type QuestionRead = ReturnType<typeof questionsWithAnswers>;

/** A question and one of its answers, as a read holds them. */
type QuestionNode = NodeOf<QuestionRead>;

/** The order every question list comes back in: the operator's arrangement,
 *  then each question's answers in theirs. */
const inQuestionOrder = (question: QuestionNode) => [
  question.sortOrder,
  question.id,
  question.answer.sortOrder,
];

/** The columns of a joined row. */
const joinedColumns = (question: QuestionNode) => ({
  a_active: question.answer.active,
  a_id: question.answer.id,
  a_question_id: question.answer.questionId,
  a_sort_order: question.answer.sortOrder,
  a_text: question.answer.text,
  q_answer_level: question.answerLevel,
  q_assign_all: question.assignAll,
  q_display_type: question.displayType,
  q_id: question.id,
  q_text: question.text,
});

/** One question and one of its answers. */
type JoinedRow = Out<ReturnType<typeof joinedColumns>>;

const joinedColumnsWithTotals = (question: QuestionNode) => ({
  ...joinedColumns(question),
  a_times_selected: question.answer.timesSelected,
});

type JoinedRowWithTotals = Out<ReturnType<typeof joinedColumnsWithTotals>>;

/** The question asks every listing. */
const asksEveryListing = (question: Node<"questions">): Expr<boolean> =>
  equal(question.assignAll, literal(1));

/** Count answers apart from assignments so neither count multiplies the other. */
const questionListRows = () => {
  const total = from(tables.listings).aggregate(countAll);
  return from(tables.questions)
    .sortedBy("sortOrder", "id")
    .select((question) => ({
      allListings: when<Counted | null>(
        [[asksEveryListing(question), total]],
        null,
      ),
      answerCount: from(tables.answers)
        .where((answer) => equal(answer.questionId, question.id))
        .aggregate(countAll),
      id: question.id,
      text: question.text,
    }));
};

/** A site-wide question needs only the total. Open each linked name once. */
export const loadQuestionList = async () => {
  const direct = from(tables.listing_questions, { question: {} }).where(
    (link) => not(asksEveryListing(link.question)),
  );
  const { questions, links, names } = await runWithPrimaryReads(() =>
    readPage({
      links: pageRows(
        direct.sortedBy("listingId").pick("questionId", "listingId"),
      ),
      names: namesByIdsPart(
        tables.listings,
        direct.values((link) => link.listingId),
      ),
      questions: pageRows(questionListRows()),
    }),
  );
  const byQuestion = Map.groupBy(links, (link) => link.questionId);
  const linkedNames = mapNotNullish((link: (typeof links)[number]) =>
    names.get(link.listingId),
  );
  return questions.map(({ allListings, answerCount, id, text }) => {
    const row = { answerCount: Number(answerCount), id, text };
    if (allListings !== null) {
      return { ...row, listingCount: Number(allListings), listingNames: null };
    }
    const listingNames = linkedNames(byQuestion.get(id) ?? []);
    return { ...row, listingCount: listingNames.length, listingNames };
  });
};

const joinedRowsWith =
  <Columns extends Selection>(select: (question: QuestionNode) => Columns) =>
  (read: QuestionRead) =>
    read.orderBy(inQuestionOrder).select(select);

const joinedRowsOf = joinedRowsWith(joinedColumns);
const joinedRowsWithTotalsOf = joinedRowsWith(joinedColumnsWithTotals);

const answerFrom = (row: JoinedRow, id: number): Answer => ({
  active: requireValue(row.a_active, "Answer row missing active"),
  id,
  questionId: requireValue(row.a_question_id, "Answer row missing questionId"),
  sortOrder: requireValue(row.a_sort_order, "Answer row missing sortOrder"),
  text: requireValue(row.a_text, "Answer row missing text"),
});

/** A question can have no answers. Keep the question and the answer order. */
const groupRowsWith =
  <Row extends JoinedRow, Option extends Answer>(
    toAnswer: (row: Row, id: number) => Option,
  ) =>
  (rows: Row[]) =>
    mapGroupedRows(
      rows,
      (row) => row.q_id,
      (id, first, groupRows) => ({
        answerLevel: first.q_answer_level,
        answers: groupRows.flatMap((row) =>
          row.a_id === null ? [] : [toAnswer(row, row.a_id)],
        ),
        assignAll: first.q_assign_all,
        displayType: first.q_display_type,
        id,
        text: first.q_text,
      }),
    );

const groupJoinedRows = groupRowsWith(answerFrom);

const groupWithTotals = groupRowsWith((row: JoinedRowWithTotals, id) => ({
  ...answerFrom(row, id),
  timesSelected: requireValue(row.a_times_selected, "Answer row missing total"),
}));

/** Keep only questions that have at least one answer */
const withAnswers = filter(
  (q: QuestionWithAnswers) =>
    q.displayType === "free_text" || q.answers.length > 0,
);

/** Include questions that have no answers yet. */
export const questionOptionsPart = () =>
  projectPageRows(joinedRowsOf(questionsWithAnswers()), groupJoinedRows);

export const getAllQuestionsWithAnswers = () => readPart(questionOptionsPart());

export const getAllQuestionsWithAnswerTotals = async (): Promise<
  QuestionWithAnswerTotals[]
> => {
  const read = joinedRowsWithTotalsOf(questionsWithAnswers());
  return groupWithTotals(await readRows(read));
};

const questionsOnListing = (listingId: number) =>
  questionsWithAnswers()
    .leftJoin("listingQuestion", tables.listing_questions, (question) =>
      and(
        equal(question.listingQuestion.questionId, question.id),
        equal(question.listingQuestion.listingId, listingId),
      ),
    )
    .where((question) =>
      or(
        asksEveryListing(question),
        notEqual(question.listingQuestion.listingId, null),
      ),
    );

const listingQuestionRows = (listingId: number) =>
  joinedRowsOf(questionsOnListing(listingId));

export const listingChoiceIds = (listingId: number) =>
  questionsOnListing(listingId).values((question) => question.answer.id);

const assignedQuestions = (rows: JoinedRow[]) =>
  withAnswers(groupJoinedRows(rows));

export const listingQuestionsPart = (listingId: number) =>
  projectPageRows(listingQuestionRows(listingId), assignedQuestions);

/** Get questions assigned to a listing, in the global question order.
 * Questions with no answers are excluded (nothing useful to ask). */
export const getQuestionsForListing = async (
  listingId: number,
): Promise<QuestionWithAnswers[]> =>
  assignedQuestions(await readRows(listingQuestionRows(listingId)));

/** Map from question ID to the set of listing IDs that use it */
export type QuestionListingMap = Map<number, number[]>;

const assignedBy =
  (assignments: Query<Node<"listing_questions">>) =>
  (question: Node<"questions">) =>
    or(
      asksEveryListing(question),
      inQuery(
        question.id,
        assignments.values((assigned) => assigned.questionId),
      ),
    );

/** A site-wide question has no need for a direct link. */
export const listingQuestionIdsPart = (listingId: number) =>
  pageIds(
    from(tables.questions)
      .where(assignedBy(from(tables.listing_questions).where({ listingId })))
      .sortedBy("sortOrder", "id")
      .pick("id"),
  );

/** Keep one row per answer, even when several listings ask the question. */
const questionsForAssignments = (
  assignments: Query<Node<"listing_questions">>,
) => questionsWithAnswers().where(assignedBy(assignments));

const groupAssignments = (memberIds: ValuesStatement<number>) =>
  from(tables.listing_questions).where((assigned) =>
    inQuery(assigned.listingId, memberIds),
  );

const groupQuestions = (memberIds: ValuesStatement<number>) =>
  questionsForAssignments(groupAssignments(memberIds));

/** Answer ids for the questions assigned to a group's member listings. */
export const groupChoiceIds = (memberIds: ValuesStatement<number>) =>
  groupQuestions(memberIds).values((question) => question.answer.id);

const groupQuestionIds = (
  memberIds: ValuesStatement<number>,
  predicate: (question: QuestionNode) => Expr<boolean>,
) =>
  groupQuestions(memberIds)
    .where(predicate)
    .values((q) => q.id);

/** Free-text questions assigned to a group at the given answer levels. */
export const groupFreeTextQuestionIds = (
  memberIds: ValuesStatement<number>,
  levels: readonly QuestionAnswerLevel[],
) =>
  groupQuestionIds(memberIds, (question) =>
    and(
      equal(question.displayType, literal("free_text")),
      among(question.answerLevel, levels),
    ),
  );

/** An empty roster has no answer summary, even for a site-wide question. */
export const groupQuestionsPart = (
  memberIds: ValuesStatement<number>,
  hasAttendees: Expr<boolean>,
) => {
  const read = groupQuestions(memberIds).where(() => hasAttendees);
  return projectPageRows(joinedRowsOf(read), assignedQuestions);
};

const assignedQuestionRows = (listingIds: number[]) => {
  if (listingIds.length === 0) return null;
  const assignments = from(tables.listing_questions).where((assigned) =>
    among(assigned.listingId, listingIds),
  );
  return questionsForAssignments(assignments)
    .orderBy(inQuestionOrder)
    .select((question) => {
      const listings = assignments
        .where((assigned) => equal(assigned.questionId, question.id))
        .scalar((assigned) =>
          valued<string>(sql`GROUP_CONCAT(${assigned.listingId})`),
        );
      return {
        ...joinedColumns(question),
        listing_ids: valued<string | null>(
          sql`CASE WHEN ${asksEveryListing(question)} THEN NULL ELSE ${listings} END`,
        ),
      };
    });
};

const questionsWithAssignments = (
  rows: (JoinedRow & { listing_ids: string | null })[],
) => {
  const listingEntries = mapGroupedRows(
    rows,
    (row) => row.q_id,
    (id, first): [number, number[]] | null =>
      first.listing_ids === null
        ? null
        : [id, map(Number)(first.listing_ids.split(","))],
  );
  const questionListingMap: QuestionListingMap = new Map(
    listingEntries.filter((entry) => entry !== null),
  );

  const questions = assignedQuestions(rows);
  return { questionListingMap, questions };
};

export const assignedQuestionsPart = (listingIds: number[]) =>
  projectPageRows(assignedQuestionRows(listingIds), questionsWithAssignments);

export const getQuestionsWithListingIds = (listingIds: number[]) =>
  readPart(assignedQuestionsPart(listingIds));

const questionWithId = (id: number) =>
  questionsWithAnswers().where((question) => equal(question.id, id));

/** Read one question with its answer choices for an HTML page. */
export const getQuestionWithAnswers = async (
  id: number,
): Promise<QuestionWithAnswers | null> => {
  const rows = await readRows(joinedRowsOf(questionWithId(id)));
  return groupJoinedRows(rows)[0] ?? null;
};

/** The admin API reads totals with the answer rows, also after a write. */
export const {
  onPrimary: getQuestionWithAnswerTotalsOnPrimary,
  onReplica: getQuestionWithAnswerTotals,
} = onReplicaAndPrimary(
  (id: number) => joinedRowsWithTotalsOf(questionWithId(id)),
  (rows): QuestionWithAnswerTotals | null => groupWithTotals(rows)[0] ?? null,
);
