import { getQuestionBookings } from "#db/questions/attendee-answers/bookings.ts";
import { getQuestionWithAnswers } from "#db/questions/queries.ts";
import { loadAnswerParent } from "#features/admin/child-parent-loaders.ts";
import { apiErrorResponse } from "#features/api/cors.ts";
import { jsonResponse } from "#features/http/response.ts";
import type { RouteHandlerFn } from "#features/http/router.ts";
import { t } from "#i18n";
import { snakeCaseKeys } from "#shared/column-names.ts";
import { recordTextChild } from "#shared/rest/child-surface.ts";
import { withApiEntity } from "#shared/rest/crud-parsers.ts";
import { bodyMappers } from "#shared/rest/field-reads.ts";
import { recordApi, recordJsonPolicy } from "#shared/rest/record-api.ts";
import { requireRequestPrivateKey } from "#shared/session/private-key.ts";
import { answerWrites } from "./answers.ts";
import { QUESTION_FIELDS } from "./fields.ts";
import { questionRecord } from "./record.ts";

// A question write reads the question field list. An answer write accepts
// the table's OptionBodySchema.
// DELETE /api/admin/questions/:questionId and
// DELETE /api/admin/questions/:questionId/answers/:answerId take the shared
// DeleteBody the crud-parsers module exports.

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

export const apiHandlers = recordApi(questionRecord, {
  childHandlers: {
    answers: recordTextChild(questionRecord, "answers", {
      childLabel: "Answer",
      loadForAdd: loadAnswerParent,
      // Free-text questions collect a typed value, never an answer id, so
      // the request is refused with the same message the HTML form answers.
      refuseAdd: (question) =>
        question.displayType === "free_text"
          ? apiErrorResponse(t("questions.answers.free_text_no_options"))
          : null,
      textLabelKey: "questions.answer_label",
      writes: answerWrites,
    }),
  },
  customHandlers: { bookings: handleQuestionBookings },
  projectResponse: (row) => ({
    ...row,
    answers: row.answers.map((answer) => snakeCaseKeys(answer)),
  }),
  // The record's rule applies the form's cap and refuses a type conversion
  // that can orphan existing answers.
  ...bodyMappers(QUESTION_FIELDS),
});
