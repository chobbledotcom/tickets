import { dateToStartEnd } from "#db/attendees/capacity/range.ts";
import { getGroupNamesByIds } from "#db/groups/names.ts";
import { getAllListings } from "#db/listings/records.ts";
import type { LineSlot, Question } from "#db/question-types.ts";
import {
  asksEachLine,
  type LineNames,
  lineLabel,
  lineSlotOf,
  namesWithMissing,
  ticketAnswerName,
} from "#db/questions/line-answers.ts";
import {
  getQuestionsWithListingIds,
  type QuestionListingMap,
} from "#db/questions/queries.ts";
import { fieldById, unique } from "#fp";
import { formatDateRangeLabel } from "#shared/date-labels.ts";
import { questionTextFlat } from "#templates/admin/questions.tsx";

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

/** Read the questions assigned to at least one of these booking rows. */
export const questionsForAnswerSlots = (
  slots: readonly Pick<AnswerSlot, "listingId">[],
) =>
  getQuestionsWithListingIds(unique(slots.map(({ listingId }) => listingId)));

/** Names of the listings, parents and packages that an answer refers to. */
export const loadAnswerLineNames = async (
  slots: readonly LineSlot[],
): Promise<LineNames> => {
  const packageIds = slots.map(({ packageGroupId }) => packageGroupId);
  // getAllListings is the listing cache that also serves one-listing reads.
  const [listings, packages] = await Promise.all([
    getAllListings(),
    getGroupNamesByIds(packageIds.filter((id) => id !== 0)),
  ]);
  return {
    listings: namesWithMissing(
      fieldById("name")(listings),
      slots.flatMap(({ listingId, parentListingId }) => [
        listingId,
        parentListingId,
      ]),
    ),
    packages: namesWithMissing(packages, packageIds),
  };
};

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
  return ticketAnswerName(
    {
      answerLevel: question.answerLevel,
      text: questionTextFlat(question.text),
    },
    date === "" ? line : `${line}, ${date}`,
    ticket.unit,
  );
};
