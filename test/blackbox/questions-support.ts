/**
 * Shared constants, wire schemas, and seeding helpers for black-box admin
 * questions tests.
 */

import { expect } from "@std/expect";
import * as v from "valibot";
import { requireValue } from "#shared/required-value.ts";
import type { Answer, Api } from "#test/blackbox/api.ts";

export const ADMIN_QUESTIONS = "/admin/questions";
export const API_QUESTIONS = "/api/admin/questions";

export const QuestionAnswerRow = v.object({
  active: v.boolean(),
  id: v.number(),
  question_id: v.number(),
  sort_order: v.number(),
  text: v.string(),
  times_selected: v.number(),
});

export const QuestionRow = v.object({
  answer_level: v.string(),
  answers: v.array(QuestionAnswerRow),
  assign_all: v.boolean(),
  display_type: v.string(),
  id: v.number(),
  text: v.string(),
});

export const QuestionEnvelope = v.object({ question: QuestionRow });
export const QuestionListEnvelope = v.object({
  questions: v.array(QuestionRow),
});

export const QuestionBookingRow = v.object({
  answer_id: v.nullable(v.number()),
  answer_text: v.nullable(v.string()),
  attendee_id: v.number(),
  created: v.string(),
  free_text: v.nullable(v.string()),
  line: v.nullable(
    v.object({
      listing_id: v.number(),
      package_group_id: v.number(),
      parent_listing_id: v.number(),
      start_at: v.nullable(v.string()),
      ticket: v.optional(v.number()),
    }),
  ),
  listing_ids: v.array(v.number()),
  question_id: v.number(),
});

export const QuestionBookingsEnvelope = v.object({
  bookings: v.array(QuestionBookingRow),
});

export type QuestionWire = v.InferOutput<typeof QuestionRow>;
export type QuestionAnswerWire = v.InferOutput<typeof QuestionAnswerRow>;

/** Assert status 200 and parse the response body against `schema`. */
export const okJson = <Schema extends v.GenericSchema>(
  res: Answer,
  schema: Schema,
): v.InferOutput<Schema> => {
  expect(res.status).toBe(200);
  return v.parse(schema, res.body);
};

/** Extract the numeric question id from an admin question redirect URL. */
export const questionIdFrom = (location: string): number =>
  Number(
    requireValue(
      /\/admin\/questions\/(\d+)/.exec(location),
      "question redirect id",
    )[1],
  );

/** Create a question through the admin JSON API and return its wire row. */
export const createQuestionApi = async (
  api: Api,
  body: Record<string, unknown>,
): Promise<QuestionWire> => {
  const res = await api.post(API_QUESTIONS, body);
  expect(res.status).toBe(201);
  return v.parse(QuestionEnvelope, res.body).question;
};

/** Add one answer to a question through the admin JSON API and return the
 *  updated question wire row. */
export const addAnswerApi = async (
  api: Api,
  questionId: number,
  text: string,
): Promise<QuestionWire> => {
  const res = await api.post(`${API_QUESTIONS}/${questionId}/answers`, {
    text,
  });
  expect(res.status).toBe(201);
  return v.parse(QuestionEnvelope, res.body).question;
};
