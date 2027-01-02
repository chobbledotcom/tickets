import { dateToStartEnd } from "#db/attendees/capacity/range.ts";
import { readPart } from "#db/fill-together.ts";
import type { LineSlot, Question } from "#db/question-types.ts";
import {
  asksEachLine,
  asksEachTicket,
  type LineNames,
  lineAnswerName,
  lineLabel,
  lineSlotOf,
} from "#db/questions/line-answers.ts";
import {
  assignedQuestionsPart,
  type QuestionListingMap,
} from "#db/questions/queries.ts";
import { unique } from "#fp";
import { formatDateRangeLabel } from "#shared/dates/labels.ts";
import { flatText } from "#shared/flat-text.ts";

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
  quantity: number;
}): AnswerSlot => ({
  ...lineSlotOf({ ...line, packageGroupId: line.packageGroupId ?? 0 }),
  bookingPackageGroupId: line.packageGroupId ?? 0,
  quantity: line.quantity,
  startAt: dateToStartEnd(line.date ?? null).startAt,
});

/** Build a page part for the questions assigned to these booking rows. */
export const questionsForAnswerSlotsPart = (
  slots: readonly Pick<AnswerSlot, "listingId">[],
) => assignedQuestionsPart(unique(slots.map(({ listingId }) => listingId)));

/** Read the questions assigned to at least one of these booking rows. */
export const questionsForAnswerSlots = (
  slots: readonly Pick<AnswerSlot, "listingId">[],
) => readPart(questionsForAnswerSlotsPart(slots));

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
  (asksEachTicket(question.answerLevel) || unit === 0);

/** The words for one ticket answer on a dated row: the question, then the
 * line and its date, then the ticket. The caller reads the date, and gives
 * the question wording that it shows and the names that it loaded. */
export const datedTicketAnswerName = (
  question: Pick<Question, "answerLevel" | "text">,
  ticket: { slot: LineSlot; startAt: string | null; unit: number },
  names: LineNames,
): string => {
  const line = lineLabel(ticket.slot, names);
  const date = formatDateRangeLabel(ticket.startAt, null);
  return lineAnswerName(
    {
      answerLevel: question.answerLevel,
      text: flatText(question.text),
    },
    date === "" ? line : `${line}, ${date}`,
    ticket.unit,
  );
};
