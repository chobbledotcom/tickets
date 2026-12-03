import type {
  DesiredListingLine,
  ListingAttendeeRow,
} from "#db/attendee-types.ts";
import { bookingSlotKey } from "#db/attendees/booking-slot.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import type {
  AnswerRowDate,
  AnswerRowIdentity,
  LineSlot,
  LineTicket,
  QuestionWithAnswers,
} from "#db/question-types.ts";
import { getAttendeeLineAnswers } from "#db/questions/attendee-answers/reads.ts";
import {
  type AttendeeLineAnswerWrite,
  lineAnswerWriteKey,
} from "#db/questions/attendee-answers/save.ts";
import {
  heldFieldName,
  lineAnswerLengthError,
  lineOfFieldOrNull,
  storedLineSlotOf,
  unitsAsked,
} from "#db/questions/line-answers.ts";
import type { QuestionListingMap } from "#db/questions/queries.ts";
import { byId } from "#fp";
import { t } from "#i18n";
import { heldFreeTexts } from "#shared/email/answers.ts";
import type { FormParams } from "#shared/form-data.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import {
  type AnswerSlot,
  answerSlotOf,
  asksOnSlot,
  datedTicketAnswerName,
  loadAnswerLineNames,
  questionsForAnswerSlots,
  slotAsksUnit,
} from "./attendee-answer-slots.ts";

export type EditLineAnswerField = {
  name: string;
  question: QuestionWithAnswers;
  slot: AnswerSlot;
  text: string;
  unit: number;
};

const rowKey = (slot: LineSlot & AnswerRowIdentity) =>
  bookingSlotKey(
    slot.listingId,
    slot.startAt,
    slot.parentListingId,
    slot.bookingPackageGroupId ?? slot.packageGroupId,
  );

const savedTexts = async (attendeeId: number): Promise<Map<string, string>> => {
  const answers = await getAttendeeLineAnswers(
    attendeeId,
    requireRequestPrivateKey,
  );
  return heldFreeTexts([], answers);
};

/** Only questions asked on held rows have controls. On refusal the submitted
 * text takes precedence over the saved value. */
export const loadEditLineAnswerFields = async (
  attendeeId: number,
  rows: ListingAttendeeRow[],
  submitted?: FormParams,
): Promise<EditLineAnswerField[]> => {
  const slots = rows
    .filter(({ quantity }) => quantity > 0)
    .map(storedLineSlotOf);
  if (slots.length === 0) return [];
  const { questionListingMap, questions } =
    await questionsForAnswerSlots(slots);
  const asked = questions.flatMap((question) =>
    slots
      .filter((slot) => asksOnSlot(question, slot, questionListingMap))
      .map((slot) => ({ question, slot })),
  );
  if (asked.length === 0) return [];
  const saved = await savedTexts(attendeeId);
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
};

type EditedAnswerField = {
  questionId: number;
  text: string;
  line: LineTicket & AnswerRowDate;
};

type AnswerFields = {
  questionsById: ReadonlyMap<number, QuestionWithAnswers>;
  questionListingMap: QuestionListingMap;
  slotsByField: ReadonlyMap<string, { target: AnswerSlot }[]>;
};

/** One edited answer, checked, or a dropped-ticket refusal awaiting names. */
type ResolvedAnswer = Result<{
  answer: AttendeeLineAnswerWrite;
  label: string;
}>;

type DroppedTicketRefusal = {
  dropped: { question: QuestionWithAnswers; slot: AnswerSlot; unit: number };
};

/** Validate changed text against the question and the row after the edit. */
const resolveEditedAnswer = (
  { line, questionId, text }: EditedAnswerField,
  { questionsById, questionListingMap, slotsByField }: AnswerFields,
): ResolvedAnswer | DroppedTicketRefusal => {
  const slots = slotsByField.get(rowKey(line));
  const slot = slots?.length === 1 ? slots[0]?.target : undefined;
  const question = questionsById.get(questionId);
  if (question === undefined) {
    return errorResult(t("attendee_form.line_answer_unknown"));
  }
  const label = question.text;
  if (
    line.startAt === undefined ||
    !slot ||
    !asksOnSlot(question, slot, questionListingMap) ||
    (question.answerLevel !== "quantity" &&
      !slotAsksUnit(slot, question, line.unit))
  ) {
    return errorResult(
      t("attendee_form.line_answer_not_asked", { name: label }),
    );
  }
  if (!slotAsksUnit(slot, question, line.unit)) {
    return { dropped: { question, slot, unit: line.unit } };
  }
  const lengthError = lineAnswerLengthError(text, label);
  if (lengthError !== null) return errorResult(lengthError);
  const { quantity: _quantity, ...row } = slot;
  return okResult({
    answer: { ...row, bookedOnly: true, questionId, text, unit: line.unit },
    label,
  });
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
        field: rowKey(before ? storedLineSlotOf(before) : target),
        target,
      };
    }),
    ({ field }) => field,
  );
  const fields = { questionListingMap, questionsById, slotsByField };
  const evaluated = edited
    // Lowering the quantity or removing an answered line posts the old text
    // from the still-visible field. That is not an edit to the answer.
    .filter(({ name, text }) => (saved.get(name)?.trim() ?? "") !== text)
    .map((field) => resolveEditedAnswer(field, fields));
  const firstByKey = new Map(
    evaluated
      .flatMap((item, at): [string, number][] =>
        "dropped" in item || !item.ok
          ? []
          : [[lineAnswerWriteKey(item.value.answer), at]],
      )
      .toReversed(),
  );
  for (const [at, item] of evaluated.entries()) {
    if ("dropped" in item) {
      const { question, slot, unit } = item.dropped;
      const name = datedTicketAnswerName(
        question,
        { slot, startAt: slot.startAt, unit },
        await loadAnswerLineNames([slot]),
      );
      return errorResult(t("attendee_form.dropped_ticket_answer", { name }));
    }
    if (!item.ok) return item;
    if (firstByKey.get(lineAnswerWriteKey(item.value.answer)) !== at) {
      return errorResult(
        t("attendee_form.duplicate_line_answer", {
          name: item.value.label,
        }),
      );
    }
  }
  return okResult(
    evaluated.flatMap((item) =>
      !("dropped" in item) && item.ok ? [item.value.answer] : [],
    ),
  );
};
