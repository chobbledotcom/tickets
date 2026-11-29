import type {
  DesiredListingLine,
  ListingAttendeeRow,
} from "#db/attendee-types.ts";
import { bookingSlotKey } from "#db/attendees/booking-slot.ts";
import { getAllGroupNames } from "#db/groups.ts";
import { getAllListings } from "#db/listings/records.ts";
import type {
  AnswerRowDate,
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
  lineLabel,
  lineSlotOfRow,
  namesWithMissing,
  ticketAnswerName,
  ticketOfFieldOrNull,
  unitsAsked,
} from "#db/questions/line-answers.ts";
import type { QuestionListingMap } from "#db/questions/queries.ts";
import { byId, fieldById } from "#fp";
import { t } from "#i18n";
import { formatDateRangeLabel } from "#shared/date-labels.ts";
import { heldFreeTexts } from "#shared/email/answers.ts";
import type { FormParams } from "#shared/form-data.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { questionTextFlat } from "#templates/admin/questions.tsx";
import {
  type AnswerSlot,
  answerSlotOf,
  asksOnSlot,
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

const storedSlotOf = (row: ListingAttendeeRow): AnswerSlot => ({
  ...lineSlotOfRow(row),
  bookingPackageGroupId: row.package_group_id,
  quantity: row.quantity,
  startAt: row.start_at,
});

const rowKey = (slot: Omit<LineTicket, "unit"> & AnswerRowDate) =>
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
  const slots = rows.filter(({ quantity }) => quantity > 0).map(storedSlotOf);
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
  name: string;
  questionId: number;
  text: string;
  ticket: LineTicket & AnswerRowDate;
};

type AnswerFields = {
  questionsById: ReadonlyMap<number, QuestionWithAnswers>;
  questionListingMap: QuestionListingMap;
  slotsByField: ReadonlyMap<string, { target: AnswerSlot }[]>;
};

const droppedTicketName = async (
  question: QuestionWithAnswers,
  slot: AnswerSlot,
  unit: number,
): Promise<string> => {
  const [listings, packages] = await Promise.all([
    getAllListings(),
    getAllGroupNames(),
  ]);
  const label = lineLabel(slot, {
    listings: namesWithMissing(fieldById("name")(listings), [
      slot.listingId,
      slot.parentListingId,
    ]),
    packages: namesWithMissing(packages, [slot.packageGroupId]),
  });
  const date = formatDateRangeLabel(slot.startAt, null);
  return ticketAnswerName(
    { ...question, text: questionTextFlat(question.text) },
    date === "" ? label : `${label}, ${date}`,
    unit,
  );
};

/** Validate changed text against the question and the row after the edit. */
const resolveEditedAnswer = async (
  { name, questionId, text, ticket }: EditedAnswerField,
  { questionsById, questionListingMap, slotsByField }: AnswerFields,
): Promise<Result<{ answer: AttendeeLineAnswerWrite; label: string }>> => {
  const slots = slotsByField.get(rowKey(ticket));
  const slot = slots?.length === 1 ? slots[0]?.target : undefined;
  const question = questionsById.get(questionId);
  const label = question?.text ?? name;
  if (
    ticket.startAt === undefined ||
    !slot ||
    !question ||
    !asksOnSlot(question, slot, questionListingMap)
  ) {
    return errorResult(t("questions.line_answer.not_booked", { name: label }));
  }
  if (!slotAsksUnit(slot, question, ticket.unit)) {
    if (question.answerLevel !== "quantity") {
      return errorResult(
        t("questions.line_answer.not_booked", { name: label }),
      );
    }
    const name = await droppedTicketName(question, slot, ticket.unit);
    return errorResult(t("attendee_form.dropped_ticket_answer", { name }));
  }
  const lengthError = lineAnswerLengthError(text, label);
  if (lengthError !== null) return errorResult(lengthError);
  const { quantity: _quantity, ...row } = slot;
  return okResult({
    answer: { ...row, questionId, text, unit: ticket.unit },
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
    const field = ticketOfFieldOrNull(name);
    const text = raw.trim();
    return field ? [{ ...field, name, text }] : [];
  });
  if (edited.length === 0) return okResult([]);
  const [saved, { questionListingMap, questions }] = await Promise.all([
    savedTexts(attendeeId),
    questionsForAnswerSlots(desired),
  ]);
  const questionsById = byId(questions);
  const slotsByField = Map.groupBy(
    desired.map((line) => {
      const target = answerSlotOf(line);
      const before = line.exists ? existingByKey.get(line.key) : undefined;
      return { field: rowKey(before ? storedSlotOf(before) : target), target };
    }),
    ({ field }) => field,
  );
  const answers: AttendeeLineAnswerWrite[] = [];
  const seen = new Set<string>();
  const fields = { questionListingMap, questionsById, slotsByField };
  for (const field of edited) {
    const { name, text } = field;
    // Lowering the quantity or removing an answered line posts the old text
    // from the still-visible field. That is not an edit to the answer.
    if ((saved.get(name)?.trim() ?? "") === text) continue;
    const resolved = await resolveEditedAnswer(field, fields);
    if (!resolved.ok) return resolved;
    const { answer, label } = resolved.value;
    const targetKey = lineAnswerWriteKey(answer);
    if (form.getAll(name).length > 1 || seen.has(targetKey)) {
      return errorResult(
        t("attendee_form.duplicate_line_answer", { name: label }),
      );
    }
    seen.add(targetKey);
    answers.push(answer);
  }
  return okResult(answers);
};
