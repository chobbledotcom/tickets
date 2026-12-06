// effects: pure
import type { QuestionWithAnswers } from "#db/question-types.ts";
import { answersOnLine } from "#db/questions/line-answers.ts";
import { sort } from "#fp";
import { t } from "#i18n";
import { compareOptionalDates } from "#shared/attendee-list-controls.ts";
import type { AttendeeTableRow } from "#shared/attendee-table-rows.ts";
import { requireValue } from "#shared/required-value.ts";
import { nonBlankLines } from "#shared/split.ts";
import type { AttendeeColumnKey } from "#shared/tables/configurable.ts";
import type {
  AttendeeColumnOpts,
  AttendeeQuestionData,
  AttendeeTableOptions,
} from "#templates/attendee-table/types.ts";

/** Format a multi-line address for inline display. */
export const formatAddressInline = (address: string): string => {
  if (!address) return "";
  return nonBlankLines(address).reduce((result, line) => {
    if (!result) return line;
    return result.endsWith(",") ? `${result} ${line}` : `${result}, ${line}`;
  }, "");
};

/** Format multi-line instructions as single-line text. */
export const formatInstructionsInline = (instructions: string): string => {
  if (!instructions) return "";
  return instructions.replace(/\r?\n+/g, " ").trim();
};

type AnswerParts = { texts: string[]; tooltips: string[] };
type AnswerDisplay = { short: string; tooltip: string };

const freeTextAnswerParts = (
  row: AttendeeTableRow,
  questionData: AttendeeQuestionData,
): AnswerParts => {
  const textByQuestion = questionData.textAnswerMap?.get(row.attendee.id);
  const lineAnswers = answersOnLine(
    questionData.lineAnswerMap,
    row.attendee.id,
    requireValue(row.line, "A row with answers must show one booking line"),
  );
  const texts: string[] = [];
  const tooltips: string[] = [];
  for (const question of questionData.questions) {
    if (question.displayType !== "free_text") continue;
    const answered = [
      textByQuestion?.get(question.id),
      ...lineAnswers
        .filter(({ questionId }) => questionId === question.id)
        .map(({ text }) => text),
    ];
    for (const text of answered) {
      if (!text) continue;
      texts.push(text);
      tooltips.push(`${question.text}: ${text}`);
    }
  }
  return { texts, tooltips };
};

/** Build the answer text and tooltip shown on one row. */
export const getAnswerDisplay = (
  row: AttendeeTableRow,
  questionData: AttendeeQuestionData,
  answerTextMap: Map<number, string>,
  answerQuestionMap: Map<number, string>,
): AnswerDisplay => {
  const attendeeId = row.attendee.id;
  const answerIds = questionData.attendeeAnswerMap.get(attendeeId) ?? [];
  const answerTexts: string[] = [];
  const tooltipParts: string[] = [];
  for (const answerId of answerIds) {
    const text = answerTextMap.get(answerId);
    const questionText = answerQuestionMap.get(answerId);
    if (text) answerTexts.push(text);
    if (text && questionText) tooltipParts.push(`${questionText}: ${text}`);
  }
  const freeText = freeTextAnswerParts(row, questionData);
  const short = [...answerTexts, ...freeText.texts].join(", ");
  return {
    short:
      questionData.changedAttendeeIds?.has(attendeeId) === true
        ? `${short} ${t("admin.attendee_table.answers_changed")}`
        : short,
    tooltip: [...tooltipParts, ...freeText.tooltips].join(", "),
  };
};

/** Build answer-id lookups in one pass over the questions. */
export const buildAnswerMaps = (
  questions: QuestionWithAnswers[],
): Pick<AttendeeColumnOpts, "answerTextMap" | "answerQuestionMap"> => {
  const answerTextMap = new Map<number, string>();
  const answerQuestionMap = new Map<number, string>();
  for (const question of questions) {
    for (const answer of question.answers) {
      answerTextMap.set(answer.id, answer.text);
      answerQuestionMap.set(answer.id, question.text);
    }
  }
  return { answerQuestionMap, answerTextMap };
};

type AttendeeRowComparator = (
  first: AttendeeTableRow,
  second: AttendeeTableRow,
) => number;

const compareAttendeeDates: AttendeeRowComparator = (first, second) =>
  compareOptionalDates(first.attendee.date, second.attendee.date);

const compareTextBy =
  (getText: (row: AttendeeTableRow) => string): AttendeeRowComparator =>
  (first, second) =>
    getText(first).localeCompare(getText(second));

const ATTENDEE_ROW_ORDER: AttendeeRowComparator[] = [
  compareAttendeeDates,
  compareTextBy((row) => row.listings[0]?.name ?? ""),
  compareTextBy((row) => row.attendee.name),
  (first, second) => first.attendee.id - second.attendee.id,
];

const compareAttendeeRows: AttendeeRowComparator = (first, second) => {
  for (const compare of ATTENDEE_ROW_ORDER) {
    const result = compare(first, second);
    if (result !== 0) return result;
  }
  return 0;
};

/** Sort attendee rows by date, listing name, attendee name, then id. */
export const sortAttendeeRows: (
  rows: AttendeeTableRow[],
) => AttendeeTableRow[] = sort(compareAttendeeRows);

/** Find columns that do not apply to the current rows and options. */
export const hiddenAttendeeColumnKeys = (
  rows: readonly AttendeeTableRow[],
  options: AttendeeTableOptions,
): Set<AttendeeColumnKey> => {
  const hidden = new Set<AttendeeColumnKey>();
  if (options.showCheckin === false && !options.showCheckinState) {
    hidden.add("status");
  }
  if (!options.showListing) hidden.add("listings");
  if (!options.showDate) hidden.add("date");
  for (const columnKey of [
    "address",
    "email",
    "phone",
    "special_instructions",
  ] as const) {
    if (!rows.some((row) => !!row.attendee[columnKey])) hidden.add(columnKey);
  }
  if (!options.questionData || options.questionData.questions.length === 0) {
    hidden.add("answers");
  }
  return hidden;
};
