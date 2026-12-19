/** Body parsing for POST /api/admin/attendees. It validates the create
 * request: contact PII, at least one booking line, the payments already
 * received, the named one-off adjustments, and the buyer's answers. Each line
 * can carry an optional agreed per-unit price. The `notifications` flag says
 * whether the booking owes its email and webhooks. The route owns the writes. */

import * as v from "valibot";
import {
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
import { parseArray, requireStrings } from "#shared/rest/crud-parsers.ts";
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
import { withApiAnswers } from "./api-attendee-answers.ts";
import type { AttendeeBody } from "./api-attendee-body.ts";
import {
  type ApiExternalLink,
  resolveExternalLink,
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
  price: v.optional(v.unknown()),
  quantity: integerAtLeast(1),
});

/** A text field, "" when absent. A non-text value is refused, never dropped. */
const optionalText = (raw: unknown, label: string): Result<string> =>
  raw === undefined
    ? okResult("")
    : typeof raw === "string"
      ? okResult(raw)
      : errorResult(`${label} must be text`);

/** One contact field: parse the text, then check it by its rule. An empty
 *  value passes (the manual-add form accepts blank contact fields). */
const contactValue = (
  body: AttendeeBody,
  key: ContactInfoKey,
): Result<string> => {
  const parsed = optionalText(body[key], key);
  if (!parsed.ok) return parsed;
  const error = contactValueError(key, parsed.value);
  if (error) return errorResult(error);
  return parsed;
};

/** The contact block's refusal, or the validated contact fields. The name is
 *  required and trimmed before the rules run. */
export const parseContact = (body: AttendeeBody): Result<ContactInfo> => {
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
): string | null => {
  if (line.date !== undefined) {
    return `${at}.date only applies to daily listings`;
  }
  if (line.durationDays !== undefined) {
    return `${at}.durationDays only applies to daily listings`;
  }
  return null;
};

/** The line's booking day, or the refusal. Date-less listings carry none. */
const resolveLineDate = (
  isDaily: boolean,
  line: v.InferOutput<typeof LINE_SCHEMA>,
  at: string,
): Result<string | null> => {
  const date = line.date ?? null;
  if (isDaily && (typeof date !== "string" || !isIsoDate(date))) {
    return errorResult(`${at}.date must be a booking day as YYYY-MM-DD`);
  }
  return okResult(date);
};

/** One line's refusal, or the validated line. */
const parseLine = (
  raw: unknown,
  listingsById: Map<number, ListingWithCount>,
  index: number,
): Result<ApiLine> => {
  const at = `lines[${index}]`;
  const parsed = v.safeParse(LINE_SCHEMA, raw);
  if (!parsed.success) {
    return errorResult(
      `${at} needs a positive listingId and quantity, and a whole durationDays from 1 to ${MAX_DURATION_DAYS}`,
    );
  }
  const line = parsed.output;
  const price = parseLinePrice(line.price, at);
  if (!price.ok) return price;
  const listing = listingsById.get(line.listingId);
  if (!listing) return errorResult(`${at} references an unknown listing`);
  if (quantityOverCap(line.quantity, listing.maxQuantity)) {
    return errorResult(`${at}.quantity is more than the listing allows`);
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

/** Parse an optional field: absent keeps `undefined`, present runs `parse`. */
const optionalField =
  <T>(parse: (raw: unknown) => Result<T>) =>
  (raw: unknown): Result<T | undefined> =>
    raw === undefined ? okResult(undefined) : parse(raw);

/** Validate a non-empty text field, or refuse it with `error`. */
const nonEmptyText = (raw: unknown, error: string): Result<string> =>
  typeof raw === "string" && raw !== "" ? okResult(raw) : errorResult(error);

/** The business time the booking happened, when the caller stamps a
 *  historical one. An absent value keeps the create-time clock. A supplied
 *  instant is normalised to the canonical UTC millisecond form the clock
 *  writes, so every stored `created` sorts the same way in date-ordered
 *  lists. */
const parseCreated = optionalField((raw) =>
  typeof raw === "string" && isInstant(raw)
    ? okResult(epochMsToIso(instantToEpochMs(raw)))
    : errorResult("created must be a valid instant as 2026-09-01T09:00:00Z"),
);

/** A true-or-false field. An absent value keeps `fallback`. Only a real
 *  boolean is accepted, so a typo never flips a choice by accident. */
export const parseFlag =
  (name: string, fallback: boolean) =>
  (raw: unknown): Result<boolean> =>
    raw === undefined || typeof raw === "boolean"
      ? okResult(raw ?? fallback)
      : errorResult(`${name} must be true or false`);

/** Whether the booking owes its notifications. The default is true, so a
 *  typo never silences a booking. */
const parseNotifications = parseFlag("notifications", true);

/** Resolve a status from a JSON body. When absent, call `fallback`. Create
 *  takes the public default. Update keeps the stored status. */
export const resolveStatusId = async <Fallback extends number | null>(
  raw: unknown,
  fallback: () => Fallback | Promise<Fallback>,
): Promise<Result<number | Fallback>> => {
  if (raw === undefined) return okResult(await fallback());
  const name = nonEmptyText(raw, "status must be text");
  if (!name.ok) return name;
  const statuses = await attendeeStatuses.getAll();
  const status = statuses.find((candidate) => candidate.name === name.value);
  return status === undefined
    ? errorResult(`Unknown status '${name.value}'`)
    : okResult(status.id);
};

/** Validate an optional caller retry token. */
const parseTicketToken = optionalField((raw) => {
  const token = nonEmptyText(raw, "ticketToken must be non-empty text");
  if (!token.ok) return token;
  // The token names the buyer's ticket page and sits inside the encrypted
  // PII blob. It shares the length cap every other create-body text field
  // carries, so it stays bounded.
  const tooLong = tooLongErrorOrNull([
    { label: "ticketToken", max: MAX_INPUT_LENGTH, text: token.value },
  ]);
  return tooLong === null ? token : errorResult(tooLong);
});

/** One JSON body read: the parsed value, or the field refusal. */
type BodyRead<Parsed> = (body: AttendeeBody) => Promise<Result<Parsed>>;

/** The status, retry token, and notification choice a body asks for, or the
 *  refusal. When the body names no status, the attendee takes the public
 *  default, matching the manual-add form. */
const parseStatusAndToken: BodyRead<{
  notifications: boolean;
  statusId: number;
  ticketToken: string | undefined;
}> = async (body) => {
  const notifications = parseNotifications(body.notifications);
  if (!notifications.ok) return notifications;
  const ticketToken = parseTicketToken(body.ticketToken);
  if (!ticketToken.ok) return ticketToken;
  const statusId = await resolveStatusId(
    body.status,
    async () => publicDefaultStatusOf(await attendeeStatuses.getAll()).id,
  );
  if (!statusId.ok) return statusId;
  return okResult({
    notifications: notifications.value,
    statusId: statusId.value,
    ticketToken: ticketToken.value,
  });
};

/** Every line's refusal, or the validated lines. The listings are resolved
 * from the database once and shared across the lines. */
const parseLines = async (linesRaw: unknown[]): Promise<Result<ApiLine[]>> => {
  const listingsById = await getListingsById();
  return parseEach((rawLine, index) => parseLine(rawLine, listingsById, index))(
    linesRaw,
  );
};

/** The raw lines of a body, or the refusal for a `lines` value that is not a
 *  non-empty array. */
export const readLinesArray = (linesRaw: unknown): Result<unknown[]> => {
  const lines = parseArray("lines", okResult)(linesRaw);
  return lines.ok && lines.value.length === 0
    ? errorResult("Add at least one booking line")
    : lines;
};

/** The validated lines of a body whose `lines` is a non-empty array. Two
 *  lines that book the same slot are refused. */
export const parseCheckedLines = async (
  linesRaw: unknown[],
): Promise<Result<ApiLine[]>> => {
  const linesResult = await parseLines(linesRaw);
  if (!linesResult.ok) return linesResult;
  return hasDuplicateBookingSlot(
    linesResult.value.map((line) => ({
      date: line.date,
      listingId: line.listing.id,
    })),
  )
    ? errorResult("Two lines book the same slot")
    : linesResult;
};

/** Parse and validate a create body. A body with no lines, an unknown listing,
 *  or an unknown status is refused before anything is written. */
export const parseCreateBody = async (
  body: AttendeeBody,
  externalLinkRef?: { readonly externalId: string; readonly sourceId: number },
): Promise<Result<ParsedApiCreate>> => {
  const contact = parseContact(body);
  if (!contact.ok) return contact;

  const linesRaw = body.lines;
  if (linesRaw === undefined) return errorResult("lines is required");
  const linesArray = readLinesArray(linesRaw);
  if (!linesArray.ok) return linesArray;
  const created = parseCreated(body.created);
  if (!created.ok) return created;
  const receipts = parseReceipts(body.payments, body.adjustments);
  if (!receipts.ok) return receipts;
  const statusAndToken = await parseStatusAndToken(body);
  if (!statusAndToken.ok) return statusAndToken;
  const externalLink = await resolveExternalLink(externalLinkRef);
  if (!externalLink.ok) return externalLink;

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
