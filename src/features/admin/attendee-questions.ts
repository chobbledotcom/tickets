/** The custom questions an attendee's listings ask, and its answers. */

import {
  type ExistingLine,
  existingListingIds,
} from "#db/attendees/atomic-update.ts";
import type { SelectedQuestionAnswers } from "#db/question-types.ts";
import { getBookedAnswers } from "#db/questions/attendee-answers/at-booking.ts";
import { getAttendeeAnswersBatch } from "#db/questions/attendee-answers/reads.ts";
import { asksEachLine } from "#db/questions/line-answers.ts";
import { getQuestionsWithListingIds } from "#db/questions/queries.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";

/** The empty question/answer set: no questions and nothing picked. A fresh
 * object each call, so callers can safely hold their own copy. */
export const emptySelectedQuestionAnswers = (): SelectedQuestionAnswers => ({
  atBooking: [],
  questions: [],
  selectedAnswerIds: [],
  selectedTextAnswers: new Map(),
});

/** Load custom questions + currently-selected answers across ALL of the
 * attendee's booked listings, and its answers at booking, for the Edit tab. */
export const loadQuestionsForExisting = async (
  attendeeId: number,
  existing: ExistingLine[],
): Promise<SelectedQuestionAnswers> => {
  const listingIds = existingListingIds(existing);
  if (listingIds.length === 0) {
    return {
      ...emptySelectedQuestionAnswers(),
      atBooking: await getBookedAnswers(attendeeId, requireRequestPrivateKey),
    };
  }
  const privateKey = await requireRequestPrivateKey();
  const [{ questions }, answers, atBooking] = await Promise.all([
    getQuestionsWithListingIds(listingIds),
    getAttendeeAnswersBatch([attendeeId], { privateKey, texts: true }),
    getBookedAnswers(attendeeId, () => Promise.resolve(privateKey)),
  ]);
  if (questions.length === 0) {
    return { ...emptySelectedQuestionAnswers(), atBooking };
  }
  return {
    atBooking,
    // A listing-level question has no field here yet. A booking-level answer
    // for it must not sit beside its answers for each listing.
    questions: questions.filter((question) => !asksEachLine(question)),
    selectedAnswerIds: answers.answerIds.get(attendeeId) ?? [],
    selectedTextAnswers: answers.textAnswers.get(attendeeId) ?? new Map(),
  };
};
