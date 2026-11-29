import { dateToStartEnd } from "#db/attendees/capacity/range.ts";
import type { LineSlot, Question } from "#db/question-types.ts";
import { asksEachLine, lineSlotOf } from "#db/questions/line-answers.ts";
import {
  getQuestionsWithListingIds,
  type QuestionListingMap,
} from "#db/questions/queries.ts";
import { unique } from "#fp";

export type AnswerSlot = LineSlot & {
  bookingPackageGroupId: number;
  quantity: number;
  startAt: string | null;
};

/** The exact row the desired booking will write. */
export const answerSlotOf = (line: {
  date?: string | null | undefined;
  listingId: number;
  packageGroupId?: number | undefined;
  parentListingId?: number | undefined;
  quantity?: number | undefined;
}): AnswerSlot => ({
  ...lineSlotOf({ ...line, packageGroupId: line.packageGroupId ?? 0 }),
  bookingPackageGroupId: line.packageGroupId ?? 0,
  quantity: line.quantity ?? 1,
  startAt: dateToStartEnd(line.date ?? null).startAt,
});

/** Read the questions assigned to at least one of these booking rows. */
export const questionsForAnswerSlots = (
  slots: readonly Pick<AnswerSlot, "listingId">[],
) =>
  getQuestionsWithListingIds(unique(slots.map(({ listingId }) => listingId)));

/** A line answer names a question assigned to that row's listing. */
export const asksOnSlot = (
  question: Question,
  slot: AnswerSlot,
  assignments: QuestionListingMap,
): boolean =>
  asksEachLine(question) &&
  (question.assignAll ||
    assignments.get(question.id)?.includes(slot.listingId) === true);

/** Only questions for each ticket ask after the first ticket. */
export const slotAsksUnit = (
  slot: AnswerSlot,
  question: Question,
  unit: number,
): boolean =>
  Number.isSafeInteger(unit) &&
  unit >= 0 &&
  unit < slot.quantity &&
  (question.answerLevel === "quantity" || unit === 0);
