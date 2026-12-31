/** The order and its ticket fields share one set of question assignments. */

import { combinePageParts } from "#db/fill-together.ts";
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
import type { ValuesStatement } from "#db/select/expression.ts";
import { sql, typedSql } from "#db/sql.ts";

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

export const attendeeListingIdsQuery = (attendeeId: number) =>
  typedSql<ValuesStatement<number>>(
    sql`SELECT DISTINCT line.listing_id
          FROM listing_attendees AS line
          JOIN listings AS listing ON listing.id = line.listing_id
         WHERE line.attendee_id = ${attendeeId}`,
  );

/** The edit tab reads its question context with the attendee record, so no
 * listing rows have to return before this part joins the same batch. */
export const questionsForAttendeePart = (attendeeId: number, key: CryptoKey) =>
  combinePageParts(
    {
      assigned: assignedQuestionsPart(attendeeListingIdsQuery(attendeeId)),
      atBooking: bookedAnswersPart(attendeeId, () => Promise.resolve(key)),
      choices: choiceAnswersPart([attendeeId]),
      texts: textAnswersPart([attendeeId], key),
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
