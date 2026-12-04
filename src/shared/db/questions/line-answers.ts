/** Questions that keep their answers on booking lines: one answer for each
 * line, or one for each ticket of a line. */

import type {
  BookingLine,
  ChildAllocation,
  ListingBooking,
} from "#db/attendee-types.ts";
import {
  type BookingSlotKey,
  bookingSlotKey,
} from "#db/attendees/booking-slot.ts";
import { expandChildAllocations } from "#db/attendees/order-parents.ts";
import type {
  AnswerRowDate,
  AnswerRowIdentity,
  LineSlot,
  LineTextAnswer,
  LineTicket,
  Question,
  QuestionAnswerLevel,
  QuestionWithAnswers,
  ScopedQuestion,
} from "#db/question-types.ts";
import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { parseEach } from "#shared/rest/crud-parsers.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";

/** How each answer level behaves: whether it attaches to booking lines, and
 * whether it asks once for each ticket of a line. */
export const ANSWER_LEVEL_SPECS: Record<
  QuestionAnswerLevel,
  { readonly perTicket: boolean; readonly scoped: boolean }
> = {
  booking: { perTicket: false, scoped: false },
  listing: { perTicket: false, scoped: true },
  quantity: { perTicket: true, scoped: true },
};

/** Whether the question keeps its answers on booking lines: one for each line,
 * or one for each ticket of a line. */
export const asksEachLine = <
  Q extends Pick<Question, "answerLevel" | "displayType">,
>(
  question: Q,
): question is ScopedQuestion<Q> =>
  question.displayType === "free_text" &&
  ANSWER_LEVEL_SPECS[question.answerLevel].scoped;

/** The slot of a booking row. A row under a parent is named by its listing and
 * parent, because one parent gives one row of a child. The package of such a
 * row is left out: the booking stamps it from the parent. */
export const lineSlotOf = (row: {
  listingId: number;
  packageGroupId: number;
  parentListingId?: number | undefined;
}): LineSlot => {
  const parentListingId = row.parentListingId ?? 0;
  return {
    listingId: row.listingId,
    packageGroupId: parentListingId === 0 ? row.packageGroupId : 0,
    parentListingId,
  };
};

/** The slot of a stored booking row. */
export const lineSlotOfRow = (row: {
  listing_id: number;
  package_group_id: number;
  parent_listing_id: number;
}): LineSlot =>
  lineSlotOf({
    listingId: row.listing_id,
    packageGroupId: row.package_group_id,
    parentListingId: row.parent_listing_id,
  });

/** The slot and quantity of a stored booking row, with no package or date lost. */
export const storedLineSlotOf = (
  row: Parameters<typeof lineSlotOfRow>[0] & {
    quantity: number;
    start_at: string | null;
  },
) => ({
  ...lineSlotOfRow(row),
  bookingPackageGroupId: row.package_group_id,
  quantity: row.quantity,
  startAt: row.start_at,
});

/** A stored answer for one ticket of a booking line. */
type StoredLineAnswer = ReturnType<typeof storedLineSlotOf> & { unit: number };

/** Whether a stored line answer sits on this booking line: the same listing,
 * parent, package and day, and both rows still book its ticket. */
const isAnswerOnLine = (answer: StoredLineAnswer, line: BookingLine): boolean =>
  answer.unit < Math.min(line.quantity, answer.quantity) &&
  answer.listingId === line.listing_id &&
  answer.parentListingId === line.parent_listing_id &&
  answer.bookingPackageGroupId === line.package_group_id &&
  (answer.startAt?.slice(0, 10) ?? null) === line.date;

/** The attendee's stored line answers that sit on one of their booking lines.
 * The attendee table and the CSV show the same answers on a row. */
export const answersOnLine = <Answer extends StoredLineAnswer>(
  answers: ReadonlyMap<number, readonly Answer[]> | undefined,
  attendeeId: number,
  line: BookingLine,
): Answer[] =>
  (answers?.get(attendeeId) ?? []).filter((answer) =>
    isAnswerOnLine(answer, line),
  );

/** A line slot as one word, the same on the page and on the server. */
export type LineKey = `${number}_${number}_${number}`;

export const lineKey = ({
  listingId,
  packageGroupId,
  parentListingId,
}: LineSlot): LineKey => `${listingId}_${parentListingId}_${packageGroupId}`;

/** Booking-slot key for a line answer or edit field, preserving the row's
 * exact package and date. */
export const bookingRowSlotKey = (
  slot: LineSlot & AnswerRowIdentity,
): BookingSlotKey =>
  bookingSlotKey(
    slot.listingId,
    slot.startAt,
    slot.parentListingId,
    slot.bookingPackageGroupId ?? slot.packageGroupId,
  );

/** One answer for each question, ticket and booking row. A row of one slot
 * on another date holds its own answer. */
export type AnswerKey = `${number}:${LineKey}:${string}:${number}`;

export const answerKey = (
  questionId: number,
  line: LineTicket & AnswerRowDate,
): AnswerKey =>
  `${questionId}:${lineKey(line)}:${line.startAt ?? ""}:${line.unit}`;

/** The form field that holds the answer to a question for one ticket of one
 * booking line. */
export type LineFieldName = `question${number}_line${LineKey}_ticket${number}`;

export const lineFieldName = (
  questionId: number,
  line: LineTicket,
): LineFieldName =>
  `question${questionId}_line${lineKey(line)}_ticket${line.unit}`;

/** Checkout uses a short field. Stored answers also name the actual package
 * and date of the booking row, even on a folded child. */
export type HeldFieldName = LineFieldName | `${LineFieldName}_at${string}`;

export const heldFieldName = (
  questionId: number,
  line: LineTicket & AnswerRowIdentity,
): HeldFieldName => {
  if (line.startAt === undefined) return lineFieldName(questionId, line);
  const row = {
    ...line,
    packageGroupId: line.bookingPackageGroupId ?? line.packageGroupId,
  };
  return `${lineFieldName(questionId, row)}_at${line.startAt ?? ""}`;
};
const FIELD_NUM = "(\\d{1,15})";
const LINE_FIELD = new RegExp(
  `^question${FIELD_NUM}_line${FIELD_NUM}_${FIELD_NUM}_${FIELD_NUM}_ticket${FIELD_NUM}(?:_at(.*))?$`,
  "u",
);

/** The question, line and ticket that a held answer name names. Any other
 * name is not a line answer, so it reads as null. */
export const lineOfFieldOrNull = (
  name: string,
): { questionId: number; line: LineTicket & AnswerRowDate } | null => {
  const match = LINE_FIELD.exec(name);
  if (match === null) return null;
  const [, questionId, listingId, parentListingId, packageGroupId, unit] =
    match.map(Number);
  const line = {
    listingId: listingId!,
    packageGroupId: packageGroupId!,
    parentListingId: parentListingId!,
    unit: unit!,
  };
  return {
    line:
      match[6] === undefined ? line : { ...line, startAt: match[6] || null },
    questionId: questionId!,
  };
};

/** Whether a stored answer is still held: the buyer still has the ticket that
 * it names. A ticket at or above the booked quantity is gone. */
export const isTicketHeld = (unit: number, quantity: number) => unit < quantity;

/** The tickets of a line that a level asks about: unit 0 for each line, or
 * one unit for each ticket of the line's quantity. Every line it is given
 * takes at least one ticket. */
export const unitsAsked = (
  level: QuestionAnswerLevel,
  quantity: number,
): number[] =>
  ANSWER_LEVEL_SPECS[level].perTicket
    ? Array.from({ length: quantity }, (_, unit) => unit)
    : [0];

/** A booking line as a question names it: its slot, its booked quantity, and
 * the words a buyer reads for it. */
export type AnswerLine = LineSlot & { label: string; quantity: number };

/** The names that a line's words are made from, by listing and by package. */
export type LineNames = {
  listings: ReadonlyMap<number, string>;
  packages: ReadonlyMap<number, string>;
};

/** The listings, children and packages of one booking page. */
type LinePage = {
  childrenByParentId: ReadonlyMap<
    number,
    readonly { listing: { id: number; name: string } }[]
  >;
  listings: readonly { listing: { id: number; name: string } }[];
  packages: readonly { groupId: number; hideListings: boolean; name: string }[];
};

/** Each listing's name by its id. */
export const listingNamesOf = (
  entries: readonly { listing: { id: number; name: string } }[],
): Map<number, string> =>
  new Map(entries.map(({ listing }) => [listing.id, listing.name]));

/** The names that a booking page shows: each listing in `shownIds`, the
 * children of those listings, and each package that shows its members. A
 * posted field can name any line, so a name that the page hides must stay
 * out of every message. */
export const pageLineNames = (
  { childrenByParentId, listings, packages }: LinePage,
  shownIds: ReadonlySet<number>,
): LineNames => ({
  listings: listingNamesOf([
    ...listings.filter(({ listing }) => shownIds.has(listing.id)),
    ...[...childrenByParentId]
      .filter(([parentId]) => shownIds.has(parentId))
      .flatMap(([, children]) => children),
  ]),
  packages: new Map(
    packages
      .filter((pkg) => !pkg.hideListings)
      .map((pkg) => [pkg.groupId, pkg.name]),
  ),
});

/** Whether a line rests in a package that hides its members. */
const inHiddenPackage = (
  slot: LineSlot,
  packages: LinePage["packages"],
): boolean =>
  packages.some(
    (pkg) => pkg.hideListings && pkg.groupId === slot.packageGroupId,
  );

/** Whether the buyer can see a line, so that the page asks about it. The
 * line's own listing, or the parent of a line under a parent, must be in
 * `shownIds`: the listings that a row on the page books. A line in a package
 * that hides its members is never seen. The page and the booking form both
 * use this rule, so a line owes an answer only when the page has its field. */
export const buyerSeesLine =
  (packages: LinePage["packages"], shownIds: ReadonlySet<number>) =>
  (slot: LineSlot): boolean =>
    shownIds.has(
      slot.parentListingId === 0 ? slot.listingId : slot.parentListingId,
    ) && !inHiddenPackage(slot, packages);

/** Whether every name that a slot's words need is known. A posted field can
 * name anything, so the submit asks before it builds the words. */
const namesKnown = (slot: LineSlot, { listings, packages }: LineNames) =>
  listings.has(slot.listingId) &&
  (slot.parentListingId === 0 || listings.has(slot.parentListingId)) &&
  (slot.packageGroupId === 0 || packages.has(slot.packageGroupId));

/** The names, with a number for each id that no record holds now. Deleting a
 * parent listing or a package leaves the child bookings and their answers. A
 * missing name reads as its number, as the bookings table shows it. */
export const namesWithMissing = (
  names: ReadonlyMap<number, string>,
  ids: readonly number[],
): Map<number, string> =>
  new Map([
    ...ids
      .filter((id) => id !== 0 && !names.has(id))
      .map((id): [number, string] => [id, `#${id}`]),
    ...names,
  ]);

/** The words a buyer reads for a line: the listing, then its parent or its
 * package when it has one. */
export const lineLabel = (slot: LineSlot, names: LineNames): string => {
  const listing = requiredMapValue(names.listings, slot.listingId);
  if (slot.parentListingId !== 0) {
    return t("questions.line_answer.with_parent", {
      listing,
      parent: requiredMapValue(names.listings, slot.parentListingId),
    });
  }
  return slot.packageGroupId === 0
    ? listing
    : t("questions.line_answer.in_package", {
        listing,
        package: requiredMapValue(names.packages, slot.packageGroupId),
      });
};

/** The words a buyer reads for one answer: the question, then the line, then
 * the ticket when the question asks for each ticket. */
export const lineAnswerName = (
  question: Pick<Question, "answerLevel" | "text">,
  lineWords: string,
  unit: number,
): string =>
  t("questions.line_answer.name", {
    line: ANSWER_LEVEL_SPECS[question.answerLevel].perTicket
      ? t("questions.line_answer.ticket", {
          line: lineWords,
          number: unit + 1,
        })
      : lineWords,
    question: question.text,
  });

/** A booking row whose package and quantity are known. */
type LineRow = { packageGroupId: number; quantity: number };

/** The booking lines that an order makes, with their quantities. They come
 * from the same split into rows that the booking itself runs, so each line
 * here is one row that the booking creates. */
export const orderLineQuantities = (
  items: readonly {
    listingId: number;
    packageGroupId?: number | undefined;
    quantity: number;
  }[],
  allocations: ChildAllocation[],
): (LineSlot & { quantity: number })[] => {
  const bookings: (ListingBooking & LineRow)[] = items.map((item) => ({
    listingId: item.listingId,
    packageGroupId: item.packageGroupId ?? 0,
    quantity: item.quantity,
  }));
  return expandChildAllocations(bookings, allocations)
    .filter((row) => row.quantity > 0)
    .map((row) => ({ ...lineSlotOf(row), quantity: row.quantity }));
};

/** The lines a question asks: all, or the ones whose listing is on its list. */
export const linesAskedBy = <Line extends LineSlot>(
  lines: readonly Line[],
  askedListingIds: readonly number[] | undefined,
): Line[] =>
  lines.filter(
    (line) =>
      askedListingIds === undefined || askedListingIds.includes(line.listingId),
  );

/** What an order is asked: its questions, the lines it books, and which
 * listings each question is assigned to. `names` gives the words for any line
 * on the page. */
export type OrderQuestions = {
  lines: readonly AnswerLine[];
  questionListingMap: ReadonlyMap<number, number[]> | undefined;
  questions: readonly QuestionWithAnswers[];
  names: LineNames;
};

/** One answer that the order owes: its question, line and ticket. */
type OwedAnswer = {
  question: QuestionWithAnswers;
  line: AnswerLine;
  unit: number;
};

const answersOwed = ({
  lines,
  questionListingMap,
  questions,
}: OrderQuestions): OwedAnswer[] =>
  questions.filter(asksEachLine).flatMap((question) =>
    linesAskedBy(lines, questionListingMap?.get(question.id)).flatMap((line) =>
      unitsAsked(question.answerLevel, line.quantity).map((unit) => ({
        line,
        question,
        unit,
      })),
    ),
  );

/** A scoped answer has the same text limit on the booking page and Edit tab. */
export const lineAnswerLengthError = (
  text: string,
  name: string,
): string | null =>
  text.length > MAX_TEXTAREA_LENGTH
    ? t("questions.line_answer.too_long", { name })
    : null;

/** Read one owed answer: present, and within the limit. */
const readOwedAnswer = (
  form: URLSearchParams,
  { line, question, unit }: OwedAnswer,
): Result<LineTextAnswer> => {
  const target: LineTicket = { ...lineSlotOf(line), unit };
  const text = (form.get(lineFieldName(question.id, target)) ?? "").trim();
  const name = lineAnswerName(question, line.label, unit);
  const error =
    lineAnswerLengthError(text, name) ??
    (text === "" ? t("questions.line_answer.missing", { name }) : null);
  return error === null
    ? okResult({ ...target, questionId: question.id, text })
    : errorResult(error);
};

/** The first posted answer that the order does not owe. It can be for a
 * ticket above a line's quantity, a line the order does not book, or a
 * question the order does not ask. A blank field is no answer. */
const unowedAnswerOrNull = (
  form: URLSearchParams,
  asked: OrderQuestions,
  owed: readonly OwedAnswer[],
): string | null => {
  const owedFields = new Set<string>(
    owed.map(({ line, question, unit }) =>
      lineFieldName(question.id, { ...lineSlotOf(line), unit }),
    ),
  );
  const questionById = new Map(asked.questions.map((q) => [q.id, q]));
  for (const [name, value] of form) {
    if (value.trim() === "" || owedFields.has(name)) continue;
    const posted = lineOfFieldOrNull(name);
    if (posted === null) continue;
    const question = questionById.get(posted.questionId);
    return question === undefined || !namesKnown(posted.line, asked.names)
      ? t("questions.line_answer.not_offered")
      : t("questions.line_answer.not_booked", {
          name: lineAnswerName(
            question,
            lineLabel(posted.line, asked.names),
            posted.line.unit,
          ),
        });
  }
  return null;
};

/** Read every answer that the line questions owe. A missing or too long answer
 * stops the booking, and so does an answer for anything the order does not
 * book. */
export const parseLineTextAnswers = (
  form: URLSearchParams,
  asked: OrderQuestions,
): Result<LineTextAnswer[]> => {
  const owed = answersOwed(asked);
  const read = parseEach((answer: OwedAnswer) => readOwedAnswer(form, answer))(
    owed,
  );
  if (!read.ok) return read;
  const unowed = unowedAnswerOrNull(form, asked, owed);
  return unowed === null ? read : errorResult(unowed);
};
