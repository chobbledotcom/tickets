import {
  type BookedLineAnswer,
  getBookedLineAnswers,
  type LineAnswerScope,
} from "#db/questions/attendee-answers/at-booking.ts";
import { t } from "#i18n";
import { requireValue } from "#shared/required-value.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { answerNote, noteLines } from "#templates/admin/answer-rows.ts";
import {
  datedTicketAnswerName,
  loadAnswerLineNames,
} from "./attendee-answer-slots.ts";

/** An answer on the attendee page, with its notes about the original. */
export type LineAnswerRow = {
  answer: string;
  name: string;
  notes: string[];
};

/** An answer row with the line, question and ticket that key it. `stringId`
 * is the text that the answer has now, or null when only the original is
 * left. */
export type KeyedLineAnswerRow = LineAnswerRow &
  Pick<BookedLineAnswer, "bookingRowId" | "questionId" | "stringId" | "unit">;

/** A removed line already shows its original as the answer, not as a change. */
const lineAnswerNotes = (answer: BookedLineAnswer): string[] => [
  ...(answer.lineRemoved && answer.question !== null
    ? []
    : noteLines(answerNote(answer))),
  ...(answer.lineRemoved ? [t("attendee_detail.no_longer_booked")] : []),
];

/** Format already-loaded line answers into display rows, reusing known listing
 * names to avoid extra queries. */
export const buildLineAnswerRows = async (
  answers: readonly BookedLineAnswer[],
  knownListingNames?: ReadonlyMap<number, string>,
): Promise<KeyedLineAnswerRow[]> => {
  if (answers.length === 0) return [];
  const names = await loadAnswerLineNames(answers, knownListingNames);
  return answers.map((answer) => {
    const showOriginal = answer.lineRemoved || answer.question === null;
    const wording = requireValue(
      answer.lineRemoved ? answer.askedAs : (answer.question ?? answer.askedAs),
      `Question ${answer.questionId} has no wording now or at booking`,
    );
    const text = showOriginal ? answer.answerAtBooking : answer.answer;
    return {
      answer: text ?? t("attendee_form.no_answer"),
      bookingRowId: answer.bookingRowId,
      name: datedTicketAnswerName(
        { answerLevel: answer.answerLevel, text: wording },
        { slot: answer, startAt: answer.startAt, unit: answer.unit },
        names,
      ),
      notes: lineAnswerNotes(answer),
      questionId: answer.questionId,
      stringId: answer.stringId,
      unit: answer.unit,
    };
  });
};

/** The answers of one scope: `booked` gives the answers on booked tickets and
 * the original answers of removed lines. `hidden` gives the answers on
 * tickets that the booking no longer holds. */
export const loadLineAnswerRows = async (
  attendeeId: number,
  scope: LineAnswerScope,
  knownListingNames?: ReadonlyMap<number, string>,
): Promise<KeyedLineAnswerRow[]> =>
  buildLineAnswerRows(
    await getBookedLineAnswers(attendeeId, requireRequestPrivateKey, scope),
    knownListingNames,
  );
