import { getAllGroupNames } from "#db/groups.ts";
import { getAllListings } from "#db/listings/records.ts";
import {
  type BookedLineAnswer,
  getBookedLineAnswers,
} from "#db/questions/attendee-answers/at-booking.ts";
import {
  isTicketHeld,
  lineLabel,
  namesWithMissing,
  ticketAnswerName,
} from "#db/questions/line-answers.ts";
import { t } from "#i18n";
import { formatDateRangeLabel } from "#shared/date-labels.ts";
import { requireValue } from "#shared/required-value.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { answerNote, noteLines } from "#templates/admin/answer-rows.ts";
import { questionTextFlat } from "#templates/admin/questions.tsx";

/** One answer as the attendee page shows it: what it answers, the answer, and
 * a note when its ticket is no longer booked. */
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
  if (!isTicketHeld(answer.unit, answer.quantity)) {
    notes.push(t("attendee_detail.no_longer_booked"));
  }
  return notes;
};

/** The answers for each line and ticket, with the original preserved when
 * the answer changes, the question is deleted, or the line is removed. */
export const loadLineAnswerRows = async (
  attendeeId: number,
): Promise<LineAnswerRow[]> => {
  const answers = await getBookedLineAnswers(
    attendeeId,
    requireRequestPrivateKey,
  );
  if (answers.length === 0) return [];
  const [listings, packages] = await Promise.all([
    getAllListings(),
    getAllGroupNames(),
  ]);
  const names = {
    listings: namesWithMissing(
      new Map(listings.map((listing) => [listing.id, listing.name])),
      answers.flatMap(({ listingId, parentListingId }) => [
        listingId,
        parentListingId,
      ]),
    ),
    packages: namesWithMissing(
      packages,
      answers.map((answer) => answer.packageGroupId),
    ),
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
      name: ticketAnswerName(
        { answerLevel: answer.answerLevel, text: questionTextFlat(wording) },
        date ? `${listing}, ${date}` : listing,
        answer.unit,
      ),
      notes: lineAnswerNotes(answer),
    };
  });
};
