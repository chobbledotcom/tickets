import { getAllGroupNames } from "#db/groups.ts";
import { getAllListings } from "#db/listings/records.ts";
import {
  type BookedLineAnswer,
  getBookedLineAnswers,
} from "#db/questions/attendee-answers/at-booking.ts";
import {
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

/** An answer on the attendee page, with its notes about the original. */
export type LineAnswerRow = {
  answer: string;
  name: string;
  notes: string[];
};

export type HiddenLineAnswerRow = LineAnswerRow & {
  id: number;
  stringId: number;
};

/** A removed line already shows its original as the answer, not as a change. */
const lineAnswerNotes = (answer: BookedLineAnswer): string[] => {
  const notes =
    answer.lineRemoved && answer.question !== null
      ? []
      : noteLines(answerNote(answer));
  if (answer.lineRemoved) notes.push(t("attendee_detail.no_longer_booked"));
  return notes;
};

const loadAnswerRows = async (
  attendeeId: number,
  scope: Parameters<typeof getBookedLineAnswers>[2],
) => {
  const answers = await getBookedLineAnswers(
    attendeeId,
    requireRequestPrivateKey,
    scope,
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
      id: answer.id,
      name: ticketAnswerName(
        { answerLevel: answer.answerLevel, text: questionTextFlat(wording) },
        date ? `${listing}, ${date}` : listing,
        answer.unit,
      ),
      notes: lineAnswerNotes(answer),
      stringId: answer.stringId,
    };
  });
};

/** Answers on booked tickets and the original answers of removed lines. */
export const loadLineAnswerRows = (
  attendeeId: number,
): Promise<LineAnswerRow[]> => loadAnswerRows(attendeeId, "booked");

/** Answers on tickets that the booking no longer holds. */
export const loadHiddenLineAnswerRows = async (
  attendeeId: number,
): Promise<HiddenLineAnswerRow[]> =>
  (await loadAnswerRows(attendeeId, "hidden")).map(
    ({ id, stringId, ...row }) => ({
      ...row,
      id: requireValue(id, "A hidden answer has no stored row"),
      stringId: requireValue(stringId, "A hidden answer has no stored text"),
    }),
  );
