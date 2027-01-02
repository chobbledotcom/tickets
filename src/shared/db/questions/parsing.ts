// effects: pure
/**
 * Pure parsing of submitted question answers from form data.
 *
 * This module has no IO — it turns a `URLSearchParams` payload plus the
 * question schema into a validated set of answer ids and free-text values.
 * The public and admin flows share one curried parser. The only policy
 * difference between them is the `optional` flag.
 */

import type {
  Answer,
  ParsedQuestionAnswers,
  QuestionWithAnswers,
  TextAnswer,
} from "#db/question-types.ts";
import { t } from "#i18n";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import {
  errorResult,
  okResult,
  parseEach,
  type Result,
} from "#shared/result.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";

export const findAnswerById = (
  question: QuestionWithAnswers,
  answerId: number,
): Answer | undefined => question.answers.find((a) => a.id === answerId);

/** Read and validate one question's submitted answer from form data. Returns
 * `"missing"` when absent, `"invalid"` for an unknown option (or an inactive
 * one when `activeOnly` is true), or the matched answer id. Shared by the
 * public (required, active-only) and admin (optional, keeps deactivated picks)
 * parsers. */
export const readQuestionAnswer = (
  form: URLSearchParams,
  question: QuestionWithAnswers,
  activeOnly = false,
):
  | { status: "missing" }
  | { status: "invalid" }
  | { status: "ok"; answerId: number } => {
  const raw = form.get(`question${question.id}`);
  if (!raw) return { status: "missing" };
  // Parse a strict positive-integer id. Using `Number.parseInt("12xyz", 10)`
  // returns `12` and lets a malformed submission match answer id 12 by
  // accident. `parsePositiveInt` rejects any non-digit input (the repo's
  // shared Valibot helper) before coercing.
  const answerId = parsePositiveInt(raw);
  if (answerId === null) return { status: "invalid" };
  const answer = findAnswerById(question, answerId);
  if (!answer || (activeOnly && !answer.active)) {
    return { status: "invalid" };
  }
  return { answerId, status: "ok" };
};

/** A single parsed question answer. */
type ParsedAnswer =
  | { kind: "choice"; answerId: number }
  | { kind: "text"; answer: TextAnswer };

/** Validate one question's submitted answer, returning the parsed answer, null
 * when skippable because `optional`, or an error message. */
type AnswerParser = (
  form: URLSearchParams,
  question: QuestionWithAnswers,
  optional: boolean,
) => Result<ParsedAnswer | null>;

const parseFreeTextAnswer: AnswerParser = (form, question, optional) => {
  const text = (form.get(`question${question.id}`) ?? "").trim();
  // Cap free-text length so an unauthenticated booking cannot submit an
  // arbitrarily large value (expensive to encrypt, large blob to retain). The
  // public input mirrors this with a maxlength. Optional means a blank answer
  // can be omitted. It never makes supplied invalid text acceptable.
  if (text.length > MAX_TEXTAREA_LENGTH) {
    return errorResult(
      t("questions.line_answer.too_long", { name: question.text }),
    );
  }
  if (text) {
    return okResult({
      answer: { questionId: question.id, text },
      kind: "text",
    });
  }
  return optional
    ? okResult(null)
    : errorResult(t("questions.line_answer.missing", { name: question.text }));
};

const parseChoiceAnswer: AnswerParser = (form, question, optional) => {
  // Public submissions can only pick an active answer. The admin edit form
  // can re-save a deactivated answer the attendee already chose.
  const answer = readQuestionAnswer(form, question, !optional);
  if (answer.status === "ok") {
    return okResult({ answerId: answer.answerId, kind: "choice" });
  }
  if (optional) return okResult(null);
  // A choice question with no active answers has nothing selectable (it is
  // hidden on the form), so it cannot block the booking.
  if (!question.answers.some((a) => a.active)) return okResult(null);
  return errorResult(
    t(
      answer.status === "missing"
        ? "questions.line_answer.missing"
        : "questions.answer.invalid",
      { name: question.text },
    ),
  );
};

const parseQuestionAnswer: AnswerParser = (form, question, optional) =>
  question.displayType === "free_text"
    ? parseFreeTextAnswer(form, question, optional)
    : parseChoiceAnswer(form, question, optional);

type QuestionAnswersParser = (
  form: URLSearchParams,
  questions: QuestionWithAnswers[],
) => ParsedQuestionAnswers;

/**
 * Curried answer parser shared by the public and admin flows. The loop and
 * per-answer lookup and validation live here once (over `readQuestionAnswer`).
 * The `optional` flag is the only policy difference between the two callers:
 *
 * - `{ optional: false }` (public booking) — every question must be answered
 *   with a valid option. The first missing or invalid one returns `ok: false`.
 * - `{ optional: true }` (admin edit) — unanswered or invalid questions are
 *   skipped. Supplied free text is still validated and can return `ok: false`.
 */
export const parseQuestionAnswers =
  (opts: { optional: boolean }): QuestionAnswersParser =>
  (
    form: URLSearchParams,
    questions: QuestionWithAnswers[],
  ): ParsedQuestionAnswers => {
    const parsed = parseEach((question: QuestionWithAnswers) =>
      parseQuestionAnswer(form, question, opts.optional),
    )(questions);
    if (!parsed.ok) return parsed;
    const answers = parsed.value.filter((item) => item !== null);
    return {
      answerIds: answers.flatMap((item) =>
        item.kind === "choice" ? [item.answerId] : [],
      ),
      ok: true,
      textAnswers: answers.flatMap((item) =>
        item.kind === "text" ? [item.answer] : [],
      ),
    };
  };
