import type { QuestionWithAnswers } from "#db/question-types.ts";
import {
  getAnswerSelectionTotals,
  getAnswerSelectionTotalsOnPrimary,
} from "#db/questions/aggregates.ts";
import { getQuestionBookings } from "#db/questions/attendee-answers/bookings.ts";
import { getQuestionWithAnswers } from "#db/questions/queries.ts";
import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import { answerWrites } from "#routes/admin/settings/questions/answers.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import { snakeCaseKeys } from "#shared/column-names.ts";
import { tooLongErrorOrNull } from "#shared/forms/text-cap.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { QUESTION_FIELDS } from "#shared/records/question-fields.ts";
import { questionRecord } from "#shared/records/questions.ts";
import { recordTextChild } from "#shared/rest/child-surface.ts";
import type { HydratedRows } from "#shared/rest/crud-api-types.ts";
import {
  type RequiredTextReader,
  withApiEntity,
  withRequiredText,
} from "#shared/rest/crud-parsers.ts";
import { bodyMappers } from "#shared/rest/field-reads.ts";
import { recordApi, recordJsonPolicy } from "#shared/rest/record-api.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";

// A question write reads the question field list. An answer write accepts
// the table's OptionBodySchema.
// DELETE /api/admin/questions/:questionId and
// DELETE /api/admin/questions/:questionId/answers/:answerId take the shared
// DeleteBody the crud-parsers module exports.

/** The answer write's text read: the shared required-text rule, then the
 *  form's input cap with the form's own words. */
const withAnswerText: RequiredTextReader = (body, run) =>
  withRequiredText(body, (text) => {
    const tooLong = tooLongErrorOrNull([
      { label: t("questions.answer_label"), max: MAX_INPUT_LENGTH, text },
    ]);
    return tooLong === null
      ? run(text)
      : Promise.resolve(apiErrorResponse(tooLong));
  });

/** Every answer row the API answers with carries its selection total, the
 *  "Times selected" count the question page shows. The JSON API sends each
 *  answer under its column names. One query covers the whole
 *  question list, so a list response costs no extra read per question. */
const hydrateAnswerStatsWith =
  (totals: (questionIds: number[]) => Promise<Map<number, number>>) =>
  async (questions: QuestionWithAnswers[]): Promise<HydratedRows> => {
    const answered = questions.filter(
      (question) => question.answers.length > 0,
    );
    const byAnswer = await totals(answered.map((question) => question.id));
    return new Map(
      answered.map((question) => [
        question.id,
        {
          answers: question.answers.map((answer) => ({
            ...snakeCaseKeys(answer),
            times_selected: requiredMapValue(byAnswer, answer.id),
          })),
        },
      ]),
    );
  };

/** The read routes' totals: the question row came from the replica, so the
 *  replica serves its answers' totals too. */
const hydrateAnswerStats = hydrateAnswerStatsWith(getAnswerSelectionTotals);

/** The write responses' totals, read from the primary: a replica can miss the
 *  answer the write just made, and a missing total throws. */
const hydrateAnswerStatsAfterWrite = hydrateAnswerStatsWith(
  getAnswerSelectionTotalsOnPrimary,
);

/** GET /api/admin/questions/:questionId/bookings — the bookings that answered
 *  the question, newest first. Owner-only, like the question pages. Free text
 *  is decrypted with the owner's key, so the answer holds the buyer's words. */
const handleQuestionBookings: RouteHandlerFn = (request, params) =>
  withApiEntity(
    request,
    getQuestionWithAnswers,
    params.questionId as number,
    "Question",
    async (question) =>
      jsonResponse({
        bookings: await getQuestionBookings(
          question.id,
          await requireRequestPrivateKey(),
        ),
      }),
    recordJsonPolicy(questionRecord.list),
  );

export const questionApiRoutes = recordApi(questionRecord, {
  childHandlers: {
    answers: recordTextChild(questionRecord, "answers", {
      childLabel: "Answer",
      confirmLabel: "Answer text",
      reader: withAnswerText,
      // Free-text questions collect a typed value, never an answer id, so
      // the request is refused with the same message the HTML form answers.
      refuseAdd: (question) =>
        question.displayType === "free_text"
          ? apiErrorResponse(t("questions.answers.free_text_no_options"))
          : null,
      writes: answerWrites,
    }),
  },
  customHandlers: { bookings: handleQuestionBookings },
  hydrate: hydrateAnswerStats,
  hydrateAfterWrite: hydrateAnswerStatsAfterWrite,
  // The record's rule applies the form's cap and refuses a type conversion
  // that can orphan existing answers.
  ...bodyMappers(QUESTION_FIELDS),
});
