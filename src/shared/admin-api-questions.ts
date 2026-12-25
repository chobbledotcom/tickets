// effects: pure
/** Wire schemas for the questions admin API: question rows, answer selection
 *  totals, booking-answer readback rows, and write bodies. */

import * as v from "valibot";
import {
  QuestionAnswerLevelSchema,
  QuestionDisplayTypeSchema,
} from "#db/question-types.ts";
import { QUESTION_FIELDS } from "#shared/records/question-fields.ts";
import { type ApiBody, apiBodyPair } from "#shared/rest/api-body-fields.ts";
import { apiFieldsOf } from "#shared/rest/field-values.ts";

/** Shared identity fields for option and answer choice rows. */
export const IdTextFields = {
  id: v.number(),
  text: v.string(),
};

/** One answer as the admin API answers with it: its text and the stored
 *  selection total the question page shows ("Times selected"). */
const AnswerRowSchema = v.looseObject({
  ...IdTextFields,
  times_selected: v.number(),
});

/** One question as the admin API answers with it. */
export const QuestionRowSchema = v.looseObject({
  answer_level: QuestionAnswerLevelSchema,
  answers: v.array(AnswerRowSchema),
  assign_all: v.boolean(),
  display_type: QuestionDisplayTypeSchema,
  id: v.number(),
  text: v.string(),
});

/** One booking that answered a question, as returned by
 *  `GET /api/admin/questions/:questionId/bookings`. */
const QuestionBookingRowSchema = v.looseObject({
  answer_id: v.nullable(v.number()),
  answer_text: v.nullable(v.string()),
  attendee_id: v.number(),
  created: v.string(),
  free_text: v.nullable(v.string()),
  line: v.nullable(
    v.looseObject({ listing_id: v.number(), ticket: v.number() }),
  ),
  listing_ids: v.array(v.number()),
  question_id: v.number(),
});

const questionBodies = apiBodyPair(apiFieldsOf(QUESTION_FIELDS));

/** Write body schemas for questions, derived from `QUESTION_FIELDS`. */
export const questionApi = {
  createBodySchema: questionBodies.create,
  updateBodySchema: questionBodies.update,
};

export type AdminApiCreateQuestionBody = ApiBody<
  typeof questionApi.createBodySchema
>;
export type AdminApiUpdateQuestionBody = ApiBody<
  typeof questionApi.updateBodySchema
>;

/** Custom read route for the bookings that answered a question. */
export const QUESTION_CUSTOM_ROUTES = {
  bookings: {
    method: "GET" as const,
    responseSchema: v.object({
      bookings: v.array(QuestionBookingRowSchema),
    }),
    subpath: ":questionId/bookings",
  },
} as const;
