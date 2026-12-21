import type {
  DesiredListingLine,
  ListingAttendeeRow,
} from "#db/attendee-types.ts";
import type { BookingSlotKey } from "#db/attendees/booking-slot.ts";
import { knownPart, type PagePart, projectPart } from "#db/fill-together.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import type {
  AnswerRowDate,
  LineTicket,
  QuestionWithAnswers,
} from "#db/question-types.ts";
import { loadAnswerLineNames } from "#db/questions/attendee-answers/names.ts";
import {
  attendeeLineAnswersPart,
  getAttendeeLineAnswers,
} from "#db/questions/attendee-answers/reads.ts";
import {
  type AttendeeLineAnswerWrite,
  lineAnswerWriteKey,
} from "#db/questions/attendee-answers/save.ts";
import {
  asksEachTicket,
  bookingRowSlotKey,
  type HeldFieldName,
  heldFieldName,
  lineAnswerLengthError,
  lineOfFieldOrNull,
  storedLineSlotOf,
  unitsAsked,
} from "#db/questions/line-answers.ts";
import type { QuestionListingMap } from "#db/questions/queries.ts";
import { byId } from "#fp";
import { t } from "#i18n";
import { type FreeTextAnswers, heldFreeTexts } from "#shared/email/answers.ts";
import type { FormParams } from "#shared/form-data.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { firstDuplicateOrNull } from "#shared/seen-before.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import {
  type AnswerSlot,
  answerSlotOf,
  asksOnSlot,
  datedTicketAnswerName,
  questionsForAnswerSlots,
  slotAsksUnit,
} from "./attendee-answer-slots.ts";
import type { EditQuestions } from "./attendee-questions.ts";

export type EditLineAnswerField = {
  name: HeldFieldName;
  question: QuestionWithAnswers;
  slot: AnswerSlot;
  text: string;
  unit: number;
};

const savedTexts = async (attendeeId: number): Promise<FreeTextAnswers> => {
  const answers = await getAttendeeLineAnswers(
    attendeeId,
    requireRequestPrivateKey,
  );
  return heldFreeTexts([], answers);
};

/** Only questions asked on held rows have controls. On refusal the submitted
 * text takes precedence over the saved value. */
export const editLineAnswerFieldsPart = (
  attendeeId: number,
  rows: ListingAttendeeRow[],
  { questionListingMap, questions }: EditQuestions["assigned"],
  submitted?: FormParams,
): PagePart<EditLineAnswerField[]> => {
  const slots = rows
    .filter(({ quantity }) => quantity > 0)
    .map(storedLineSlotOf);
  const asked = questions.flatMap((question) =>
    slots
      .filter((slot) => asksOnSlot(question, slot, questionListingMap))
      .map((slot) => ({ question, slot })),
  );
  if (asked.length === 0) return knownPart([]);
  return projectPart(
    attendeeLineAnswersPart(attendeeId, requireRequestPrivateKey),
    (answers) => {
      const saved = heldFreeTexts([], answers);
      return asked.flatMap(({ question, slot }) =>
        unitsAsked(question.answerLevel, slot.quantity).map((unit) => {
          const name = heldFieldName(question.id, { ...slot, unit });
          return {
            name,
            question,
            slot,
            text: submitted?.get(name) ?? saved.get(name) ?? "",
            unit,
          };
        }),
      );
    },
  );
};

type EditedAnswerField = {
  questionId: number;
  text: string;
  line: LineTicket & AnswerRowDate;
};

type AnswerFields = {
  questionsById: ReadonlyMap<number, QuestionWithAnswers>;
  questionListingMap: QuestionListingMap;
  slotsByField: ReadonlyMap<BookingSlotKey, { target: AnswerSlot }[]>;
};
/** One edited answer, checked, or a dropped-ticket refusal awaiting names. */
type EvaluatedAnswer =
  | { kind: "ok"; answer: AttendeeLineAnswerWrite; label: string }
  | { kind: "error"; error: string }
  | {
      kind: "dropped";
      question: QuestionWithAnswers;
      slot: AnswerSlot;
      unit: number;
    };

/** Validate changed text against the question and the row after the edit. */
const resolveEditedAnswer = (
  { line, questionId, text }: EditedAnswerField,
  { questionsById, questionListingMap, slotsByField }: AnswerFields,
): EvaluatedAnswer => {
  const slots = slotsByField.get(bookingRowSlotKey(line));
  const slot = slots?.length === 1 ? slots[0]?.target : undefined;
  const question = questionsById.get(questionId);
  if (question === undefined) {
    return { error: t("attendee_form.line_answer_unknown"), kind: "error" };
  }
  const label = question.text;
  if (
    line.startAt === undefined ||
    !slot ||
    !asksOnSlot(question, slot, questionListingMap) ||
    (!asksEachTicket(question.answerLevel) &&
      !slotAsksUnit(slot, question, line.unit))
  ) {
    return {
      error: t("attendee_form.line_answer_not_asked", { name: label }),
      kind: "error",
    };
  }
  if (!slotAsksUnit(slot, question, line.unit)) {
    return { kind: "dropped", question, slot, unit: line.unit };
  }
  const lengthError = lineAnswerLengthError(text, label);
  if (lengthError !== null) return { error: lengthError, kind: "error" };
  const { quantity: _quantity, ...row } = slot;
  return {
    answer: { ...row, bookedOnly: true, questionId, text, unit: line.unit },
    kind: "ok",
    label,
  };
};

/** Field names pin to the old row so a date edit still moves that row's answer
 * with it. The actual write pins to the row after the booking edit. */
export const parseEditLineAnswers = async (
  form: FormParams,
  attendeeId: number,
  desired: DesiredListingLine[],
  existingByKey: ReadonlyMap<string, ListingAttendeeRow>,
): Promise<Result<AttendeeLineAnswerWrite[]>> => {
  const edited = [...form].flatMap(([name, raw]) => {
    const field = lineOfFieldOrNull(name);
    const text = raw.trim();
    return field ? [{ ...field, name, text }] : [];
  });
  if (edited.length === 0) return okResult([]);
  // The parse skips a field whose text matches the stored text. A replica can
  // lag behind a recent save, so this read uses the primary.
  const [saved, { questionListingMap, questions }] = await Promise.all([
    runWithPrimaryReads(() => savedTexts(attendeeId)),
    questionsForAnswerSlots(desired),
  ]);
  const questionsById = byId(questions);
  const slotsByField = Map.groupBy(
    desired.map((line) => {
      const target = answerSlotOf(line);
      const before = line.exists ? existingByKey.get(line.key) : undefined;
      return {
        field: bookingRowSlotKey(before ? storedLineSlotOf(before) : target),
        target,
      };
    }),
    ({ field }) => field,
  );
  const fields = { questionListingMap, questionsById, slotsByField };
  const evaluated = edited
    // Lowering the quantity or removing an answered line posts the old text
    // from the still-visible field. That is not an edit to the answer.
    .filter(
      ({ line, questionId, text }) =>
        (saved.get(heldFieldName(questionId, line))?.trim() ?? "") !== text,
    )
    .map((field) => resolveEditedAnswer(field, fields));
  const valid = evaluated.flatMap((item, at) =>
    item.kind === "ok" ? [{ ...item, at }] : [],
  );
  const duplicate = firstDuplicateOrNull(valid, ({ answer }) =>
    lineAnswerWriteKey(answer),
  );
  const firstDuplicateAt = duplicate?.item.at ?? -1;
  for (const [at, item] of evaluated.entries()) {
    if (item.kind === "dropped") {
      const { question, slot, unit } = item;
      const name = datedTicketAnswerName(
        question,
        { slot, startAt: slot.startAt, unit },
        await loadAnswerLineNames([slot]),
      );
      return errorResult(t("attendee_form.dropped_ticket_answer", { name }));
    }
    if (item.kind === "error") return errorResult(item.error);
    if (at === firstDuplicateAt) {
      return errorResult(
        t("attendee_form.duplicate_line_answer", { name: item.label }),
      );
    }
  }
  return okResult(valid.map(({ answer }) => answer));
};
