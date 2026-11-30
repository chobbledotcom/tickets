/** Questions that keep one answer on each booking line they ask on. */

import type { AnswerRowDate, LineSlot, Question } from "#db/question-types.ts";

/** Whether the question keeps one answer on each booking line. */
export const asksEachLine = (
  question: Pick<Question, "answerLevel" | "displayType">,
): boolean =>
  question.displayType === "free_text" && question.answerLevel === "listing";

/** The slot of a booking row. A row under a parent is named by its listing and
 * parent, because one parent gives one row of a child. The package of such a
 * row is left out: the booking stamps it from the parent. */
export const lineSlotOf = (row: {
  listingId: number;
  packageGroupId: number;
  parentListingId?: number | undefined;
}): LineSlot => {
  const parentListingId = row.parentListingId ?? 0;
  return {
    listingId: row.listingId,
    packageGroupId: parentListingId === 0 ? row.packageGroupId : 0,
    parentListingId,
  };
};

/** A line slot as one word. */
const lineKey = ({
  listingId,
  packageGroupId,
  parentListingId,
}: LineSlot): string => `${listingId}_${parentListingId}_${packageGroupId}`;

/** One answer for each question and booking row. A row of one slot on
 * another date holds its own answer. */
export const answerKey = (
  questionId: number,
  line: LineSlot & AnswerRowDate,
): string => `${questionId}:${lineKey(line)}:${line.startAt ?? ""}`;
