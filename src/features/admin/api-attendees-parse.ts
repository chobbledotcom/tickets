/** Body parsing for POST /api/admin/attendees. It validates the create
 * request: contact PII, at least one booking line, the payments already
 * received, the named one-off adjustments, and the buyer's answers. Each line
 * can carry an optional agreed per-unit price. The `notifications` flag says
 * whether the booking owes its email and webhooks. The route owns the writes. */

import * as v from "valibot";
import {
  type AttendeeStatus,
  attendeeStatuses,
  publicDefaultStatusOf,
} from "#db/attendee-statuses.ts";
import type { ListingBooking } from "#db/attendee-types.ts";
import { hasDuplicateBookingSlot } from "#db/attendees/booking-slot.ts";
import { annotateOrderParents } from "#db/attendees/order-parents.ts";
import { getListingsById } from "#db/listings/records.ts";
import type { AttendeeAnswerSet } from "#db/questions/attendee-answers/save.ts";
import { requiredMapValue } from "#fp";
import {
  type BookingInputCode,
  parseLinePrice,
  parseReceipts,
  quantityOverCap,
} from "#shared/booking-inputs.ts";
import { countsPerDate } from "#shared/capacity-rules.ts";
import type { CreateAdjustment } from "#shared/checkout-complete.ts";
import {
  CONTACT_INFO_KEYS,
  type ContactInfoKey,
  contactInfoFrom,
} from "#shared/contact-info.ts";
import { tooLongErrorOrNull } from "#shared/forms/text-cap.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { paramFault, type Refusal } from "#shared/param-faults.ts";
import {
  type FieldFault,
  parseArray,
  requireStrings,
} from "#shared/rest/crud-parsers.ts";
import {
  errorResult,
  okResult,
  parseEach,
  type Result,
} from "#shared/result.ts";
import { isIsoDate } from "#shared/validation/date-string.ts";
import { integerAtLeast } from "#shared/validation/number.ts";
import {
  epochMsToIso,
  instantToEpochMs,
  isInstant,
} from "#shared/validation/timestamp.ts";
import { contactValueError } from "#templates/fields/validators.ts";
import {
  type ContactInfo,
  clampDurationDays,
  type ListingWithCount,
  MAX_DURATION_DAYS,
} from "#types";
import {
  type AnswerFaultCode,
  withApiAnswers,
} from "./api-attendee-answers.ts";
import type { AttendeeBody } from "./api-attendee-body.ts";
import {
  type ApiExternalLink,
  parseExternalLink,
} from "./api-attendees-external.ts";
import { answerSlotOf } from "./attendee-answer-slots.ts";

/** One validated booking line: its listing, the quantities the caller chose,
 * and the optional per-unit price override (minor units) they agreed. */
export type ApiLine = {
  date: string | null;
  durationDays: number;
  listing: ListingWithCount;
  price: number | undefined;
  quantity: number;
};

/** The ids of the listings the lines book, in line order. */
export const lineListingIds = (lines: ApiLine[]): number[] =>
  lines.map((line) => line.listing.id);

/** The validated create body. It holds the contact PII, the resolved status,
 * the optional retry token, and at least one booking line. It also holds the
 * payments received now, the named one-off adjustments, and the answers. */
export type ParsedApiCreate = ContactInfo & {
  adjustments: CreateAdjustment[];
  answers: AttendeeAnswerSet | null;
  bookings: ListingBooking[];
  /** The business time the booking happened, when the caller stamps a
   * historical one. Absent means now at insert. */
  created: string | undefined;
  /** The external source and id the attendee is stored under, when the body
   * names one. */
  externalLink: ApiExternalLink | undefined;
  lines: ApiLine[];
  /** False for an imported booking: it owes no buyer email and fires no
   * webhook. True is the default. */
  notifications: boolean;
  payments: number[];
  statusId: number;
  ticketToken: string | undefined;
};

const LINE_SCHEMA = v.object({
  date: v.optional(v.union([v.string(), v.null()])),
  durationDays: v.optional(
    v.pipe(integerAtLeast(1), v.maxValue(MAX_DURATION_DAYS)),
  ),
  listingId: integerAtLeast(1),
  quantity: integerAtLeast(1),
});

/** The kinds of fault in a create body. A page writes its own sentence for
 *  each kind. */
type CreateFaultCode =
  | AnswerFaultCode
  | BookingInputCode
  | FieldFault["code"]
  | "array"
  | "boolean"
  | "date"
  | "fixed"
  | "instant"
  | "link"
  | "link_id"
  | "link_type"
  | "line"
  | "listing"
  | "quantity"
  | "status"
  | "taxable"
  | "text";

/** A refused create or update body, or words that suit a person already (a
 *  contact rule holds catalog text). */
export type CreateRefusal = Refusal<CreateFaultCode>;

/** A text field, "" when absent. A non-text value is refused, never dropped. */
const optionalText = (
  raw: unknown,
  label: string,
): Result<string, CreateRefusal> =>
  raw === undefined
    ? okResult("")
    : typeof raw === "string"
      ? okResult(raw)
      : errorResult(paramFault("text", label, "must be text"));

/** One contact field: parse the text, then check it by its rule. An empty
 *  value passes (the manual-add form accepts blank contact fields). */
const contactValue = (
  body: AttendeeBody,
  key: ContactInfoKey,
): Result<string, CreateRefusal> => {
  const parsed = optionalText(body[key], key);
  if (!parsed.ok) return parsed;
  const error = contactValueError(key, parsed.value);
  if (error) return errorResult(error);
  return parsed;
};

/** The contact block's refusal, or the validated contact fields. The name is
 *  required and trimmed before the rules run. */
export const parseContact = (
  body: AttendeeBody,
): Result<ContactInfo, CreateRefusal> => {
  const required = requireStrings({ name: body.name }, ["name"]);
  if (!required.ok) return required;
  const checked = { ...body, ...required.value };
  const parsed = parseEach((key: ContactInfoKey) => {
    const value = contactValue(checked, key);
    return value.ok ? okResult([key, value.value] as const) : value;
  })(CONTACT_INFO_KEYS);
  if (!parsed.ok) return parsed;
  const values = new Map(parsed.value);
  return okResult(contactInfoFrom((key) => requiredMapValue(values, key)));
};

/** The standard-line refusal, or null when the line carries none of the
 *  daily-only fields. */
const standardLineRefusal = (
  line: v.InferOutput<typeof LINE_SCHEMA>,
  at: string,
): CreateRefusal | null => {
  if (line.date !== undefined) {
    return paramFault("date", `${at}.date`, "only applies to daily listings");
  }
  if (line.durationDays !== undefined) {
    return paramFault(
      "date",
      `${at}.durationDays`,
      "only applies to daily listings",
    );
  }
  return null;
};

/** The line's booking day, or the refusal. Date-less listings carry none. */
const resolveLineDate = (
  isDaily: boolean,
  line: v.InferOutput<typeof LINE_SCHEMA>,
  at: string,
): Result<string | null, CreateRefusal> => {
  const date = line.date ?? null;
  if (isDaily && (typeof date !== "string" || !isIsoDate(date))) {
    return errorResult(
      paramFault("date", `${at}.date`, "must be a booking day as YYYY-MM-DD"),
    );
  }
  return okResult(date);
};

/** One line's refusal, or the validated line. */
const parseLine = (
  raw: unknown,
  listingsById: Map<number, ListingWithCount>,
  index: number,
): Result<ApiLine, CreateRefusal> => {
  const at = `lines[${index}]`;
  const price = parseLinePrice(
    (raw as Record<string, unknown> | null)?.price,
    at,
  );
  if (!price.ok) return price;
  const parsed = v.safeParse(LINE_SCHEMA, raw);
  if (!parsed.success) {
    return errorResult(
      paramFault(
        "line",
        at,
        `needs a positive listingId and quantity, and a whole durationDays from 1 to ${MAX_DURATION_DAYS}`,
      ),
    );
  }
  const line = parsed.output;
  const listing = listingsById.get(line.listingId);
  if (!listing) {
    return errorResult(
      paramFault("listing", at, "references an unknown listing"),
    );
  }
  if (quantityOverCap(line.quantity, listing.maxQuantity)) {
    return errorResult(
      paramFault(
        "quantity",
        `${at}.quantity`,
        "is more than the listing allows",
      ),
    );
  }
  const isDaily = countsPerDate(listing.listingType);
  if (!isDaily) {
    const refusal = standardLineRefusal(line, at);
    if (refusal !== null) return errorResult(refusal);
  }
  const date = resolveLineDate(isDaily, line, at);
  if (!date.ok) return date;
  return okResult({
    date: date.value,
    durationDays: isDaily ? clampDurationDays(line.durationDays ?? 1) : 1,
    listing,
    price: price.value,
    quantity: line.quantity,
  });
};

/** The business time the booking happened, when the caller stamps a
 *  historical one. An absent value keeps the create-time clock. A supplied
 *  instant is normalised to the canonical UTC millisecond form the clock
 *  writes, so every stored `created` sorts the same way in date-ordered
 *  lists. */
const parseCreated = (
  raw: unknown,
): Result<string | undefined, CreateRefusal> => {
  if (raw === undefined) return okResult(undefined);
  return typeof raw === "string" && isInstant(raw)
    ? okResult(epochMsToIso(instantToEpochMs(raw)))
    : errorResult(
        paramFault(
          "instant",
          "created",
          "must be a valid instant as 2026-09-01T09:00:00Z",
        ),
      );
};

/** A true-or-false field. An absent value keeps `fallback`. Only a real
 *  boolean is accepted, so a typo never flips a choice by accident. */
export const parseFlag =
  (name: string, fallback: boolean) =>
  (raw: unknown): Result<boolean, CreateRefusal> =>
    raw === undefined || typeof raw === "boolean"
      ? okResult(raw ?? fallback)
      : errorResult(paramFault("boolean", name, "must be true or false"));

/** Whether the booking owes its notifications. The default is true, so a
 *  typo never silences a booking. */
const parseNotifications = parseFlag("notifications", true);

/** The status a create body asks for. A named status resolves by name. When
 * the body names none, the attendee takes the public default, the same
 * coercion the manual-add form makes. A site with no public default is a
 * broken setup and fails loudly, never a silent status-less booking. */
export const resolveStatusId = (
  name: string | undefined,
  statuses: AttendeeStatus[],
): Result<number, CreateRefusal> => {
  if (name !== undefined) {
    const status = statuses.find((candidate) => candidate.name === name);
    return status === undefined
      ? errorResult(paramFault("status", "", `Unknown status '${name}'`))
      : okResult(status.id);
  }
  return okResult(publicDefaultStatusOf(statuses).id);
};

/** One JSON body read: the parsed value, or the field refusal. */
type BodyRead<Parsed> = (
  body: AttendeeBody,
) => Promise<Result<Parsed, CreateRefusal>>;

/** The status, retry token, and notification choice a body asks for, or the
 *  refusal. */
const parseStatusAndToken: BodyRead<{
  notifications: boolean;
  statusId: number;
  ticketToken: string | undefined;
}> = async (body) => {
  const notifications = parseNotifications(body.notifications);
  if (!notifications.ok) return notifications;
  const status = body.status;
  if (status !== undefined && (typeof status !== "string" || status === "")) {
    return errorResult(paramFault("text", "status", "must be text"));
  }
  const ticketToken = body.ticketToken;
  if (
    ticketToken !== undefined &&
    !v.is(v.pipe(v.string(), v.minLength(1)), ticketToken)
  ) {
    return errorResult(
      paramFault("text", "ticketToken", "must be non-empty text"),
    );
  }
  // The token names the buyer's ticket page and sits inside the encrypted
  // PII blob. It shares the length cap every other create-body text field
  // carries, so it stays bounded.
  const tooLong =
    typeof ticketToken === "string"
      ? tooLongErrorOrNull([
          { label: "ticketToken", max: MAX_INPUT_LENGTH, text: ticketToken },
        ])
      : null;
  if (tooLong !== null) return errorResult(tooLong);
  const statuses = await attendeeStatuses.getAll();
  const statusId = resolveStatusId(status as string | undefined, statuses);
  if (!statusId.ok) return statusId;
  return okResult({
    notifications: notifications.value,
    statusId: statusId.value,
    ticketToken: ticketToken as string | undefined,
  });
};

/** A read of a body's lines: the validated lines, or the refusal. */
type LinesRead = (
  linesRaw: unknown[],
) => Promise<Result<ApiLine[], CreateRefusal>>;

/** Every line's refusal, or the validated lines. The listings are resolved
 * from the database once and shared across the lines. */
const parseLines: LinesRead = async (linesRaw) => {
  const listingsById = await getListingsById();
  return parseArray("lines", (rawLine, index) =>
    parseLine(rawLine, listingsById, index),
  )(linesRaw);
};

/** A refusal of the `lines` value: the state of the booking, not one field. */
const lineRefusal = (rule: string): Result<never, CreateRefusal> =>
  errorResult(paramFault("line", "", rule));

/** The raw lines of a body, or the refusal for a `lines` value that is not a
 *  non-empty array. */
export const readLinesArray = (
  linesRaw: unknown,
): Result<unknown[], CreateRefusal> => {
  const lines = parseArray<unknown, never>("lines", (rawLine: unknown) =>
    okResult(rawLine),
  )(linesRaw);
  return lines.ok && lines.value.length === 0
    ? lineRefusal("Add at least one booking line")
    : lines;
};

/** The validated lines of a body whose `lines` is a non-empty array. Two
 *  lines that book the same slot are refused. */
export const parseCheckedLines: LinesRead = async (linesRaw) => {
  const linesResult = await parseLines(linesRaw);
  if (!linesResult.ok) return linesResult;
  return hasDuplicateBookingSlot(
    linesResult.value.map((line) => ({
      date: line.date,
      listingId: line.listing.id,
    })),
  )
    ? lineRefusal("Two lines book the same slot")
    : linesResult;
};

/** Parse and validate a create body. A body with no lines, an unknown listing,
 *  or an unknown status is refused before anything is written. */
export const parseCreateBody: BodyRead<ParsedApiCreate> = async (body) => {
  const contact = parseContact(body);
  if (!contact.ok) return contact;

  const linesRaw = body.lines;
  if (linesRaw === undefined) {
    return errorResult(paramFault("line", "lines", "is required"));
  }
  const linesArray = readLinesArray(linesRaw);
  if (!linesArray.ok) return linesArray;
  const statusAndToken = await parseStatusAndToken(body);
  if (!statusAndToken.ok) return statusAndToken;
  const created = parseCreated(body.created);
  if (!created.ok) return created;
  const externalLink = await parseExternalLink(body);
  if (!externalLink.ok) return externalLink;
  const receipts = parseReceipts(body.payments, body.adjustments);
  if (!receipts.ok) return receipts;

  const linesResult = await parseCheckedLines(linesArray.value);
  if (!linesResult.ok) return linesResult;
  const lines = linesResult.value;
  const bookings = await annotateOrderParents(
    lines.map(({ date, durationDays, listing, quantity }) => ({
      date,
      ...(date === null ? {} : { durationDays }),
      listingId: listing.id,
      quantity,
    })),
  );
  return withApiAnswers(
    body.answers,
    bookings.map(answerSlotOf),
    (answers) => ({
      ...contact.value,
      adjustments: receipts.value.adjustments,
      answers,
      bookings,
      created: created.value,
      externalLink: externalLink.value,
      lines,
      notifications: statusAndToken.value.notifications,
      payments: receipts.value.payments,
      statusId: statusAndToken.value.statusId,
      ticketToken: statusAndToken.value.ticketToken,
    }),
  );
};
