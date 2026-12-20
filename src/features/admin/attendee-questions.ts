/** The order and its ticket fields share one set of question assignments. */

import {
  type ExistingLine,
  existingListingIds,
} from "#db/attendees/atomic-update.ts";
import { combinePageParts, readPart } from "#db/fill-together.ts";
import type { SelectedQuestionAnswers } from "#db/question-types.ts";
import { bookedAnswersPart } from "#db/questions/attendee-answers/at-booking.ts";
import {
  choiceAnswersPart,
  textAnswersPart,
} from "#db/questions/attendee-answers/reads.ts";
import { asksEachLine } from "#db/questions/line-answers.ts";
import {
  assignedQuestionsPart,
  type getQuestionsWithListingIds,
} from "#db/questions/queries.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";

export type EditQuestions = SelectedQuestionAnswers & {
  assigned: Awaited<ReturnType<typeof getQuestionsWithListingIds>>;
};

export const emptySelectedQuestionAnswers = (): EditQuestions => ({
  assigned: { questionListingMap: new Map(), questions: [] },
  atBooking: [],
  questions: [],
  selectedAnswerIds: [],
  selectedTextAnswers: new Map(),
});

export const questionsForExistingPart = (
  attendeeId: number,
  existing: ExistingLine[],
  key: CryptoKey,
) => {
  const ids = existing.length ? [attendeeId] : [];
  return combinePageParts(
    {
      assigned: assignedQuestionsPart(existingListingIds(existing)),
      atBooking: bookedAnswersPart(attendeeId, () => Promise.resolve(key)),
      choices: choiceAnswersPart(ids),
      texts: textAnswersPart(ids, key),
    },
    ({ assigned, atBooking, choices, texts }): EditQuestions => {
      if (!assigned.questions.length)
        return { ...emptySelectedQuestionAnswers(), atBooking };
      return {
        assigned,
        atBooking,
        questions: assigned.questions.filter(
          (question) => !asksEachLine(question),
        ),
        selectedAnswerIds: choices.get(attendeeId) ?? [],
        selectedTextAnswers: texts.get(attendeeId) ?? new Map(),
      };
    },
  );
};

export const loadQuestionsForExisting = async (
  attendeeId: number,
  existing: ExistingLine[],
) =>
  readPart(
    questionsForExistingPart(
      attendeeId,
      existing,
      await requireRequestPrivateKey(),
    ),
  );
