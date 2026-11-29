import * as v from "valibot";
import type { QuestionWithAnswers, TextAnswer } from "#db/question-types.ts";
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
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { integerAtLeast } from "#shared/validation/number.ts";
import { OptionalNullableStringSchema } from "#shared/validation/string.ts";
import {
  type AnswerSlot,
  asksOnSlot,
  questionsForAnswerSlots,
  slotAsksUnit,
} from "./attendee-answer-slots.ts";

type BookingChoice = { answerId: number; questionId: number };
type ApiAnswer = BookingChoice | TextAnswer | AttendeeLineAnswerWrite;

const POSITIVE_ID = integerAtLeast(1);
const SCOPED_SLOT = v.strictObject({
  listing_id: POSITIVE_ID,
  package_group_id: v.optional(integerAtLeast(0)),
  parent_listing_id: v.optional(integerAtLeast(0)),
  start_at: OptionalNullableStringSchema,
  ticket: v.optional(integerAtLeast(0), 0),
});

const parseFreeText = (
  raw: unknown,
  questionId: number,
  at: string,
): Result<TextAnswer> => {
  if (typeof raw !== "string" || raw.trim() === "") {
    return errorResult(`${at}.freeText must be non-empty text`);
  }
  const text = raw.trim();
  return text.length > MAX_TEXTAREA_LENGTH
    ? errorResult(
        `${at}.freeText must be ${MAX_TEXTAREA_LENGTH} characters or fewer`,
      )
    : okResult({ questionId, text });
};

const parseChoice = (
  raw: unknown,
  question: QuestionWithAnswers,
  at: string,
): Result<BookingChoice> => {
  const answer = v.is(POSITIVE_ID, raw)
    ? findAnswerById(question, raw)
    : undefined;
  if (!answer)
    return errorResult(`${at}.answerId is not one of the question's answers`);
  if (!answer.active)
    return errorResult(`${at}.answerId is a deactivated answer`);
  return okResult({ answerId: answer.id, questionId: question.id });
};

type AnswerContext = {
  questionsById: Map<number, QuestionWithAnswers>;
  questionListingMap: QuestionListingMap;
  slotsByListing: Map<number, AnswerSlot[]>;
};

const parseScopedText = (
  entry: Record<string, unknown>,
  question: QuestionWithAnswers,
  { questionListingMap, slotsByListing }: AnswerContext,
  at: string,
): Result<AttendeeLineAnswerWrite> => {
  const parsed = v.safeParse(SCOPED_SLOT, entry.line);
  if (!parsed.success) {
    return errorResult(
      `${at}.line needs a listing_id and valid booking row fields`,
    );
  }
  const { listing_id, package_group_id, parent_listing_id, start_at, ticket } =
    parsed.output;
  const candidates =
    slotsByListing
      .get(listing_id)
      ?.filter(
        (slot) =>
          (parent_listing_id === undefined ||
            slot.parentListingId === parent_listing_id) &&
          (start_at === undefined || slot.startAt === start_at) &&
          (package_group_id === undefined ||
            slot.bookingPackageGroupId === package_group_id),
      ) ?? [];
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
        ...text.value,
        ...path,
        bookingPackageGroupId: slot.bookingPackageGroupId,
        startAt: slot.startAt,
        unit: ticket,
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
): Result<BookingChoice | TextAnswer> =>
  kind === "choice"
    ? parseChoice(entry.answerId, question, at)
    : parseFreeText(entry.freeText, question.id, at);

const parseAnswer = (
  raw: unknown,
  context: AnswerContext,
  at: string,
): Result<ApiAnswer> => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return errorResult(`${at} must name a question and an answer`);
  }
  const entry = raw as Record<string, unknown>;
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

/** The array cannot name the same booking question or scoped answer twice. */
const rejectDuplicateAnswers = (answers: ApiAnswer[]): Result<void> => {
  const seen = new Set<string>();
  for (const [index, answer] of answers.entries()) {
    const scoped = "listingId" in answer;
    const key = scoped ? lineAnswerWriteKey(answer) : String(answer.questionId);
    if (seen.has(key)) {
      const target = scoped ? " for the same booking row and unit" : "";
      return errorResult(
        `answers[${index}] answers question ${answer.questionId} twice${target}`,
      );
    }
    seen.add(key);
  }
  return okResult(undefined);
};

const answerSetFor = (
  answers: ApiAnswer[],
  questions: QuestionWithAnswers[],
): Result<AttendeeAnswerSet> => {
  const checked = rejectDuplicateAnswers(answers);
  if (!checked.ok) return checked;
  const answerIds: number[] = [];
  const textAnswers: TextAnswer[] = [];
  const lineAnswers: AttendeeLineAnswerWrite[] = [];
  for (const answer of answers) {
    if ("listingId" in answer) lineAnswers.push(answer);
    else if ("answerId" in answer) answerIds.push(answer.answerId);
    else textAnswers.push(answer);
  }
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
    questionListingMap,
    questionsById: byId(questions),
    slotsByListing: Map.groupBy(booked, ({ listingId }) => listingId),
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
