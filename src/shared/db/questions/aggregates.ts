/**
 * Answer-selection aggregates and modifier links.
 *
 * `answers.times_selected` is a trigger-maintained total that the owner can
 * also edit manually (and recalculate from `attendee_answers` when it drifts).
 * The `modifier_id` column links an answer to the price modifier it triggers.
 */

import { execute, queryOne } from "#db/client.ts";
import {
  type AggregateRecalculation,
  type AggregateValues,
  aggregateRepairs,
} from "#db/common-schema.ts";
import { projectPageRows } from "#db/fill-together.ts";
import { records } from "#db/record-table.ts";
import { valued } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { update } from "#db/write.ts";
import { fieldById } from "#fp";
import { requireValue } from "#shared/required-value.ts";

/** The owner-editable, trigger-maintained aggregate columns on an answer. */
export const ANSWER_AGGREGATE_FIELDS = ["timesSelected"] as const;

export type AnswerAggregateField = (typeof ANSWER_AGGREGATE_FIELDS)[number];

export type AnswerAggregateValues = AggregateValues<AnswerAggregateField>;

export type AnswerAggregateRecalculation =
  AggregateRecalculation<AnswerAggregateField>;

const selectionCount = (answerId: SqlStatement) =>
  valued<number>(
    sql`(SELECT COUNT(*) FROM attendee_answers AS attendee_answer
         WHERE attendee_answer.answer_id = ${answerId})`,
  );

export const answerAggregates = aggregateRepairs(tables.answers, {
  timesSelected: selectionCount(sql`answers.id`),
});

/** The stored selection total for each answer on the question detail page. */
export const answerSelectionTotalsPart = (questionIds: number[]) =>
  projectPageRows(
    questionIds.length
      ? from(tables.answers)
          .where({ questionId: questionIds })
          .pick("id", "timesSelected")
      : null,
    (rows) => fieldById("timesSelected")(rows),
  );

const selectionTotals = (answer: Node<"answers">) => ({
  current: answer.timesSelected,
  recalculated: selectionCount(answer.id),
});

/** The answer can disappear before the recount reads it. */
export const getAnswerAggregateRecalculationOrNull = async (
  answerId: number,
): Promise<AnswerAggregateRecalculation | null> => {
  const timesSelected = await queryOne(
    records.answers.byId(answerId).select(selectionTotals),
  );
  return timesSelected === null ? null : { timesSelected };
};

/** The selected modifier and the stored total belong to the same answer. */
export const answerEditPart = (answerId: number) =>
  projectPageRows(
    records.answers.byId(answerId).select((answer) => ({
      ...selectionTotals(answer),
      modifierId: answer.modifierId,
    })),
    ([row]) => {
      const { modifierId, ...timesSelected } = requireValue(
        row,
        "Missing answer",
      );
      return { modifierId, timesSelected };
    },
  );

/** Point a single answer at an "answer"-trigger modifier, or clear the link
 * (null). The inverse of setModifierAnswers, driven from the answer's own edit
 * page so an answer carries at most one modifier. */
export const setAnswerModifier = async (
  answerId: number,
  modifierId: number | null,
): Promise<void> => {
  await execute(update(tables.answers, { modifierId }).where({ id: answerId }));
};
