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
} from "#db/questions/line-answers.ts";
import type { QuestionListingMap } from "#db/questions/queries.ts";
import { byId } from "#fp";
import { t } from "#i18n";
import { heldFreeTexts } from "#shared/email/answers.ts";
import type { FormParams } from "#shared/form-data.ts";
import { parseEach } from "#shared/rest/crud-parsers.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import {
  type AnswerSlot,
  answerSlotOf,
  asksOnSlot,
  questionsForAnswerSlots,
} from "./attendee-answer-slots.ts";

export type EditLineAnswerField = {
  name: string;
  question: QuestionWithAnswers;
  slot: AnswerSlot;
  text: string;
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
  return asked.map(({ question, slot }) => {
    const name = heldFieldName(question.id, slot);
    return {
      name,
      question,
      slot,
      text: submitted?.get(name) ?? saved.get(name) ?? "",
    };
  });
};

type EditedAnswerField = {
  questionId: number;
  text: string;
  line: LineSlot & AnswerRowDate;
};

type AnswerFields = {
  questionsById: ReadonlyMap<number, QuestionWithAnswers>;
  questionListingMap: QuestionListingMap;
  slotsByField: ReadonlyMap<string, { target: AnswerSlot }[]>;
};

/** One edited answer, checked, or the refusal of its field. */
type ResolvedAnswer = Result<{
  answer: AttendeeLineAnswerWrite;
  label: string;
}>;

/** Validate changed text against the question and the row after the edit. */
const resolveEditedAnswer = (
  { line, questionId, text }: EditedAnswerField,
  { questionsById, questionListingMap, slotsByField }: AnswerFields,
): ResolvedAnswer => {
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
    !asksOnSlot(question, slot, questionListingMap)
  ) {
    return errorResult(
      t("attendee_form.line_answer_not_asked", { name: label }),
    );
  }
  const lengthError = lineAnswerLengthError(text, label);
  if (lengthError !== null) return errorResult(lengthError);
  const { quantity: _quantity, ...row } = slot;
  return okResult({
    answer: { ...row, bookedOnly: true, questionId, text },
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
  const booked = desired.filter(({ quantity }) => quantity > 0);
  // The parse skips a field whose text matches the stored text. A replica can
  // lag behind a recent save, so this read uses the primary.
  const [saved, { questionListingMap, questions }] = await Promise.all([
    runWithPrimaryReads(() => savedTexts(attendeeId)),
    questionsForAnswerSlots(booked),
  ]);
  const questionsById = byId(questions);
  const slotsByField = Map.groupBy(
    booked.map((line) => {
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
  const resolved = edited
    // Removing an answered line can post its old, unchanged text.
    .filter(({ name, text }) => (saved.get(name)?.trim() ?? "") !== text)
    .map((field) => resolveEditedAnswer(field, fields));
  const keys = resolved.map((result) =>
    result.ok ? lineAnswerWriteKey(result.value.answer) : "",
  );
  // A repeated field, or two rows that the edit moves onto one row. The first
  // refusal in field order answers.
  const checked = parseEach((result: ResolvedAnswer, at: number) =>
    !result.ok || keys.indexOf(lineAnswerWriteKey(result.value.answer)) === at
      ? result
      : errorResult(
          t("attendee_form.duplicate_line_answer", {
            name: result.value.label,
          }),
        ),
  )(resolved);
  return checked.ok
    ? okResult(checked.value.map(({ answer }) => answer))
    : checked;
};
