import * as v from "valibot";
import type {
  QuestionWithAnswers,
  ScopedQuestion,
  TextAnswer,
} from "#db/question-types.ts";
import {
  type AttendeeAnswerSet,
  type AttendeeLineAnswerWrite,
  lineAnswerWriteKey,
} from "#db/questions/attendee-answers/save.ts";
import { asksEachLine } from "#db/questions/line-answers.ts";
import { findAnswerById } from "#db/questions/parsing.ts";
import type { QuestionListingMap } from "#db/questions/queries.ts";
import { byId } from "#fp";
import { parseEach } from "#shared/booking-inputs.ts";
import { withinCaps } from "#shared/forms/text-cap.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { firstDuplicateOrNull } from "#shared/seen-before.ts";
import { integerAtLeast } from "#shared/validation/number.ts";
import { OptionalNullableStringSchema } from "#shared/validation/string.ts";
import { isRecord } from "#types";
import {
  type AnswerSlot,
  asksOnSlot,
  questionsForAnswerSlots,
  slotAsksUnit,
} from "./attendee-answer-slots.ts";

type ApiAnswer =
  | { kind: "choice"; answerId: number; questionId: number }
  | { kind: "text"; answer: TextAnswer }
  | { kind: "line"; answer: AttendeeLineAnswerWrite };
const POSITIVE_ID = integerAtLeast(1);
const SCOPED_SLOT = v.strictObject({
  listing_id: POSITIVE_ID,
  package_group_id: v.optional(integerAtLeast(0)),
  parent_listing_id: v.optional(integerAtLeast(0)),
  start_at: OptionalNullableStringSchema,
  ticket: v.optional(integerAtLeast(0), 0),
});

/** A blank text is no answer, so it clears the answer. */
const parseFreeText = (
  raw: unknown,
  questionId: number,
  at: string,
): Result<TextAnswer> => {
  if (typeof raw !== "string") {
    return errorResult(`${at}.freeText must be text`);
  }
  const text = raw.trim();
  return withinCaps(
    [{ label: `${at}.freeText`, max: MAX_TEXTAREA_LENGTH, text }],
    { questionId, text },
  );
};

const parseChoice = (
  raw: unknown,
  question: QuestionWithAnswers,
  at: string,
): Result<Extract<ApiAnswer, { kind: "choice" }>> => {
  const answer = v.is(POSITIVE_ID, raw)
    ? findAnswerById(question, raw)
    : undefined;
  if (!answer)
    return errorResult(`${at}.answerId is not one of the question's answers`);
  if (!answer.active)
    return errorResult(`${at}.answerId is a deactivated answer`);
  return okResult({
    answerId: answer.id,
    kind: "choice",
    questionId: question.id,
  });
};

type AnswerContext = {
  booked: AnswerSlot[];
  questionsById: Map<number, QuestionWithAnswers>;
  questionListingMap: QuestionListingMap;
};

/** Whether a booked row has the listing and each other field the answer names. */
const hasNamedFields = (
  line: v.InferOutput<typeof SCOPED_SLOT>,
  slot: AnswerSlot,
): boolean =>
  slot.listingId === line.listing_id &&
  (line.parent_listing_id === undefined ||
    slot.parentListingId === line.parent_listing_id) &&
  (line.start_at === undefined || slot.startAt === line.start_at) &&
  (line.package_group_id === undefined ||
    slot.bookingPackageGroupId === line.package_group_id);

const parseScopedText = (
  entry: Record<string, unknown>,
  question: ScopedQuestion<QuestionWithAnswers>,
  { booked, questionListingMap }: AnswerContext,
  at: string,
): Result<Extract<ApiAnswer, { kind: "line" }>> => {
  const parsed = v.safeParse(SCOPED_SLOT, entry.line);
  if (!parsed.success) {
    return errorResult(
      `${at}.line needs a listing_id and valid booking row fields`,
    );
  }
  const { ticket } = parsed.output;
  const candidates = booked.filter((slot) =>
    hasNamedFields(parsed.output, slot),
  );
  if (candidates.length > 1) {
    return errorResult(`${at}.line must identify one booked row`);
  }
  const slot = candidates[0];
  if (!slot) return errorResult(`${at}.line does not name a booked row`);
  if (!asksOnSlot(question, slot, questionListingMap)) {
    return errorResult(`${at} names a question this listing does not ask`);
  }
  if (!slotAsksUnit(slot, question, ticket)) {
    return errorResult(`${at}.line.ticket is not asked on this booked row`);
  }
  const text = parseFreeText(entry.freeText, question.id, at);
  const { quantity: _quantity, ...row } = slot;
  return text.ok
    ? okResult({
        answer: {
          ...text.value,
          ...row,
          bookedOnly: true,
          unit: ticket,
        },
        kind: "line",
      })
    : text;
};

/** Validate which of the two answer fields the question accepts. */
const readAnswerKind = (
  entry: Record<string, unknown>,
  question: QuestionWithAnswers,
  at: string,
): Result<"choice" | "text"> => {
  const hasAnswerId = entry.answerId !== undefined;
  if (hasAnswerId === (entry.freeText !== undefined)) {
    return errorResult(`${at} must name an answerId or a freeText, not both`);
  }
  if (hasAnswerId && question.displayType === "free_text") {
    return errorResult(`${at}.answerId only applies to choice questions`);
  }
  if (!hasAnswerId && question.displayType !== "free_text") {
    return errorResult(`${at}.freeText only applies to free-text questions`);
  }
  return okResult(hasAnswerId ? "choice" : "text");
};

const parseBookingAnswer = (
  entry: Record<string, unknown>,
  question: QuestionWithAnswers,
  kind: "choice" | "text",
  at: string,
): Result<Exclude<ApiAnswer, { kind: "line" }>> => {
  if (kind === "choice") return parseChoice(entry.answerId, question, at);
  const text = parseFreeText(entry.freeText, question.id, at);
  return text.ok ? okResult({ answer: text.value, kind: "text" }) : text;
};

const parseAnswer = (
  raw: unknown,
  context: AnswerContext,
  at: string,
): Result<ApiAnswer> => {
  if (!isRecord(raw)) {
    return errorResult(`${at} must name a question and an answer`);
  }
  const entry = raw;
  if (!v.is(POSITIVE_ID, entry.questionId)) {
    return errorResult(`${at}.questionId must be a positive whole number`);
  }
  const question = context.questionsById.get(entry.questionId);
  const scoped = entry.line !== undefined && entry.line !== null;
  if (!question || (!scoped && asksEachLine(question))) {
    return errorResult(`${at} names a question this booking does not ask`);
  }
  const kind = readAnswerKind(entry, question, at);
  if (!kind.ok) return kind;
  if (scoped) {
    return asksEachLine(question)
      ? parseScopedText(entry, question, context, at)
      : errorResult(
          `${at} names a booking question, which does not take booking row fields`,
        );
  }
  return parseBookingAnswer(entry, question, kind.value, at);
};

/** The key that two answers to the same thing share. A scoped answer names
 * its booking row. */
const duplicateKey = (answer: ApiAnswer): string => {
  if (answer.kind === "line") return lineAnswerWriteKey(answer.answer);
  if (answer.kind === "text") return String(answer.answer.questionId);
  return String(answer.questionId);
};

/** The array cannot name the same booking question or scoped answer twice. */
const rejectDuplicateAnswers = (answers: ApiAnswer[]): Result<void> => {
  const duplicate = firstDuplicateOrNull(answers, duplicateKey);
  if (duplicate === null) return okResult(undefined);
  const { index, item } = duplicate;
  const questionId =
    item.kind === "choice" ? item.questionId : item.answer.questionId;
  const target =
    item.kind === "line" ? " for the same booking row and unit" : "";
  return errorResult(
    `answers[${index}] answers question ${questionId} twice${target}`,
  );
};

const collectKind = <K extends ApiAnswer["kind"], R>(
  answers: readonly ApiAnswer[],
  kind: K,
  pick: (entry: Extract<ApiAnswer, { kind: K }>) => R,
): R[] =>
  answers
    .filter(
      (entry): entry is Extract<ApiAnswer, { kind: K }> => entry.kind === kind,
    )
    .map(pick);

const answerSetFor = (
  answers: ApiAnswer[],
  questions: QuestionWithAnswers[],
): Result<AttendeeAnswerSet> => {
  const checked = rejectDuplicateAnswers(answers);
  if (!checked.ok) return checked;
  const lineAnswers = collectKind(answers, "line", ({ answer }) => answer);
  const answerIds = collectKind(answers, "choice", ({ answerId }) => answerId);
  // The replace clears a blank booking answer.
  const textAnswers = collectKind(
    answers,
    "text",
    ({ answer }) => answer,
  ).filter(({ text }) => text !== "");
  const replaceBooking =
    answers.length === 0 || lineAnswers.length < answers.length;
  const replaceBookingAnswers = replaceBooking
    ? questions
        .filter((question) => !asksEachLine(question))
        .map(({ id }) => id)
    : [];
  return okResult({
    answerIds,
    lineAnswers,
    replaceBookingAnswers,
    textAnswers,
  });
};

/** An omitted field leaves all answers alone. A supplied list patches scoped
 * answers and replaces the visible booking answers only if it names booking
 * answers or is empty. A scoped-only list never clears booking answers. */
const parseApiAnswers = async (
  raw: unknown,
  desired: AnswerSlot[],
): Promise<Result<AttendeeAnswerSet | null>> => {
  if (raw === undefined) return okResult(null);
  const booked = desired.filter((slot) => slot.quantity > 0);
  const { questions, questionListingMap } =
    await questionsForAnswerSlots(booked);
  const context = {
    booked,
    questionListingMap,
    questionsById: byId(questions),
  };
  const answers = parseEach(raw, "answers", (entry, at) =>
    parseAnswer(entry, context, at),
  );
  return answers.ok ? answerSetFor(answers.value, questions) : answers;
};

/** Complete a validated booking only after its answer selection is valid. */
export const withApiAnswers = async <T>(
  raw: unknown,
  slots: AnswerSlot[],
  finish: (answers: AttendeeAnswerSet | null) => T,
): Promise<Result<T>> => {
  const result = await parseApiAnswers(raw, slots);
  return result.ok ? okResult(finish(result.value)) : result;
};
