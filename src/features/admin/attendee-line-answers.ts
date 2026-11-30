import { getGroupNamesByIds } from "#db/groups/names.ts";
import { getAllListings } from "#db/listings/records.ts";
import {
  type BookedLineAnswer,
  getBookedLineAnswers,
} from "#db/questions/attendee-answers/at-booking.ts";
import {
  lineAnswerName,
  lineLabel,
  namesWithMissing,
} from "#db/questions/line-answers.ts";
import { t } from "#i18n";
import { formatDateRangeLabel } from "#shared/date-labels.ts";
import { requireValue } from "#shared/required-value.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { answerNote, noteLines } from "#templates/admin/answer-rows.ts";
import { questionTextFlat } from "#templates/admin/questions.tsx";

/** One answer as the attendee page shows it, with a note when its line is no
 * longer booked. */
export type LineAnswerRow = {
  answer: string;
  name: string;
  notes: string[];
};

/** A removed line already shows its original as the answer, not as a change. */
const lineAnswerNotes = (answer: BookedLineAnswer): string[] => {
  const notes =
    answer.lineRemoved && answer.question !== null
      ? []
      : noteLines(answerNote(answer));
  if (answer.quantity < 1) notes.push(t("attendee_detail.no_longer_booked"));
  return notes;
};

/** The answers for each line, with the original preserved when the answer
 * changes, the question is deleted, or the line is removed. */
export const loadLineAnswerRows = async (
  attendeeId: number,
): Promise<LineAnswerRow[]> => {
  const answers = await getBookedLineAnswers(
    attendeeId,
    requireRequestPrivateKey,
  );
  if (answers.length === 0) return [];
  const packageIds = answers.map((answer) => answer.packageGroupId);
  // getAllListings is the listing cache that also serves one-listing reads.
  const [listings, packages] = await Promise.all([
    getAllListings(),
    getGroupNamesByIds(packageIds.filter((id) => id !== 0)),
  ]);
  const names = {
    listings: namesWithMissing(
      new Map(listings.map((listing) => [listing.id, listing.name])),
      answers.flatMap(({ listingId, parentListingId }) => [
        listingId,
        parentListingId,
      ]),
    ),
    packages: namesWithMissing(packages, packageIds),
  };
  return answers.map((answer) => {
    const showOriginal = answer.lineRemoved || answer.question === null;
    const wording = requireValue(
      answer.lineRemoved ? answer.askedAs : (answer.question ?? answer.askedAs),
      `Question ${answer.questionId} has no wording now or at booking`,
    );
    const listing = lineLabel(answer, names);
    const date = formatDateRangeLabel(answer.startAt, null);
    const text = showOriginal ? answer.answerAtBooking : answer.answer;
    return {
      answer: text ?? t("attendee_form.no_answer"),
      name: lineAnswerName(
        { text: questionTextFlat(wording) },
        date ? `${listing}, ${date}` : listing,
      ),
      notes: lineAnswerNotes(answer),
    };
  });
};
