/** Question and answer fixtures shared by the booking suites. */

import { queryAll } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { seedQuestion } from "./question-seeds.ts";

/** A radio question with one chosen answer, optionally assigned to listings —
 * the smallest question a booking can answer. */
export const createQuestionWithAnswer = async (
  assignedTo: number[] = [],
  texts: { answer?: string; question?: string } = {},
): Promise<{ answerId: number; questionId: number }> => {
  const {
    answers: [answer],
    question,
  } = await seedQuestion({
    answers: [texts.answer ?? "Chosen"],
    listingIds: assignedTo,
    text: texts.question ?? "Choose one",
  });
  return { answerId: answer.id, questionId: question.id };
};

/** A free-text question assigned to listings — the smallest question a
 * buyer can type an answer into. */
export const createFreeTextQuestion = async (
  assignedTo: number[] = [],
): Promise<number> =>
  (
    await seedQuestion({
      displayType: "free_text",
      listingIds: assignedTo,
      text: "Anything else?",
    })
  ).question.id;

/** The used_count of every interned string, in id order. The trigger keeps
 *  this column, so a save that interns or releases a string moves it. */
export const stringUsedCounts = async (): Promise<number[]> =>
  (
    await queryAll<{ used_count: number }>(sql`SELECT used_count FROM strings`)
  ).map((row) => row.used_count);
