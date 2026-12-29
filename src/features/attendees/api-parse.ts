/** Domain validation for POST /api/admin/attendees after the wire schema
 *  (`CreateAttendeeBodySchema`) accepts the JSON shape. Resolves listings,
 *  status, external source, and answers against live records. */

import type * as v from "valibot";
import type { ListingBooking } from "#db/attendee-types.ts";
import { hasDuplicateBookingSlot } from "#db/attendees/booking-slot.ts";
import { annotateOrderParents } from "#db/attendees/order-parents.ts";
import { readPage } from "#db/fill-together.ts";
import { allListingsPart, getListingsById } from "#db/listings/records.ts";
import type { AttendeeAnswerSet } from "#db/questions/attendee-answers/save.ts";
import {
  attendeeStatuses,
  attendeeStatusesPart,
  publicDefaultStatusOf,
} from "#features/statuses/db.ts";
import { byId } from "#fp";
import { countsPerDate } from "#shared/capacity-rules.ts";
import type { CreateAdjustment } from "#shared/checkout-complete.ts";
import {
  CONTACT_INFO_KEYS,
  type ContactInfoKey,
  contactInfoFrom,
} from "#shared/contact-info.ts";
import { paramFault, type Refusal } from "#shared/param-faults.ts";
import { parseApiBody } from "#shared/rest/crud-parsers.ts";
import {
  errorResult,
  okResult,
  parseEach,
  type Result,
} from "#shared/result.ts";
import { isIsoDate } from "#shared/validation/date-string.ts";
import { contactValueError } from "#templates/fields/validators.ts";
import {
  type ContactInfo,
  clampDurationDays,
  type ListingWithCount,
} from "#types";
import { answerSlotOf } from "./answer-slots.ts";
import { type AnswerFaultCode, withApiAnswers } from "./api-answers.ts";
import {
  type ApiExternalLink,
  externalSourceLinkPart,
  resolveExternalSource,
} from "./api-external.ts";
import {
  type AttendeeLineInput,
  CreateAttendeeBodySchema,
} from "./api-schema.ts";
import { formatIndexedIssue, quantityOverCap } from "./booking-inputs.ts";

/** One validated booking line: its listing, the quantities the caller chose,
 *  and the optional per-unit price override (minor units) they agreed. */
export type ApiLine = {
  date: string | null;
  durationDays: number;
  listing: ListingWithCount;
  price: number | undefined;
  quantity: number;
};

/** The validated create body. It holds the contact PII, the resolved status,
 *  the optional retry token, and at least one booking line. It also holds the
 *  payments received now, the named one-off adjustments, and the answers. */
export type ParsedApiCreate = ContactInfo & {
  adjustments: CreateAdjustment[];
  answers: AttendeeAnswerSet | null;
  bookings: ListingBooking[];
  /** The business time the booking happened, when the caller stamps a
   *  historical one. Absent means now at insert. */
  created: string | undefined;
  /** The external source and id the attendee is stored under, when the body
   *  names one. */
  externalLink: ApiExternalLink | undefined;
  lines: ApiLine[];
  /** False for an imported booking: it owes no buyer email and fires no
   *  webhook. True is the default. */
  notifications: boolean;
  payments: number[];
  statusId: number;
  ticketToken: string | undefined;
};

/** Validate every contact field's format and length rules. */
const validateContact = (contact: ContactInfo): Result<ContactInfo> => {
  for (const key of CONTACT_INFO_KEYS) {
    const error = contactValueError(key, contact[key]);
    if (error) return errorResult(error);
  }
  return okResult(contact);
};

type CreateFaultCode =
  | AnswerFaultCode
  | "date"
  | "line"
  | "link"
  | "listing"
  | "quantity"
  | "status";

export type CreateRefusal = Refusal<CreateFaultCode>;

/** The standard-line refusal, or null when the line carries none of the
 *  daily-only fields. */
const standardLineRefusal = (
  line: AttendeeLineInput,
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
  line: AttendeeLineInput,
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

/** One line's domain refusal, or the validated line against its listing. */
const parseLine = (
  line: AttendeeLineInput,
  listingsById: Map<number, ListingWithCount>,
  index: number,
): Result<ApiLine, CreateRefusal> => {
  const at = `lines[${index}]`;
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
    price: line.price,
    quantity: line.quantity,
  });
};

const findStatusId = (
  name: string,
  statuses: readonly { id: number; name: string }[],
): Result<number, CreateRefusal> => {
  const status = statuses.find((candidate) => candidate.name === name);
  return status === undefined
    ? errorResult(paramFault("status", "", `Unknown status '${name}'`))
    : okResult(status.id);
};

/** Resolve a status name against preloaded statuses, or fall back when absent. */
const resolveStatusFromList = <Fallback extends number | null>(
  name: string | undefined,
  statuses: readonly { id: number; name: string }[],
  fallback: () => Fallback,
): Result<number | Fallback, CreateRefusal> =>
  name === undefined ? okResult(fallback()) : findStatusId(name, statuses);

/** Resolve a status name against stored statuses. When absent, call `fallback`.
 *  Create takes the public default. Update keeps the stored status. */
export const resolveStatusId = async <Fallback extends number | null>(
  name: string | undefined,
  fallback: () => Fallback | Promise<Fallback>,
): Promise<Result<number | Fallback, CreateRefusal>> =>
  name === undefined
    ? okResult(await fallback())
    : findStatusId(name, await attendeeStatuses.getAll());

const parseCheckedLinesFrom = (
  linesRaw: readonly AttendeeLineInput[],
  listingsById: Map<number, ListingWithCount>,
): Result<ApiLine[], CreateRefusal> => {
  const linesResult = parseEach((line: AttendeeLineInput, index) =>
    parseLine(line, listingsById, index),
  )(linesRaw);
  if (!linesResult.ok) return linesResult;
  return hasDuplicateBookingSlot(
    linesResult.value.map((line) => ({
      date: line.date,
      listingId: line.listing.id,
    })),
  )
    ? errorResult(paramFault("line", "", "Two lines book the same slot"))
    : linesResult;
};

type OptionalContactFields = { [K in ContactInfoKey]?: string | undefined };

/** Parse the attendee wire body, validate merged contact fields, and run `finish`. */
export const withHeaderContact = async <
  Input,
  Output extends OptionalContactFields,
  T,
  E = string,
>(
  schema: v.GenericSchema<Input, Output>,
  body: Record<string, unknown>,
  fallbackContact: (key: ContactInfoKey) => string,
  finish: (header: {
    contact: ContactInfo;
    data: Output;
  }) => Promise<Result<T, E>>,
): Promise<Result<T, Refusal | E>> => {
  const wire = parseApiBody(schema, body, formatIndexedIssue);
  if (!wire.ok) return wire;
  const data = wire.value;
  const contact = validateContact(
    contactInfoFrom((key) => data[key] ?? fallbackContact(key)),
  );
  if (!contact.ok) return contact;
  return finish({ contact: contact.value, data });
};

/** Validate parsed lines against stored listings and reject duplicate slots. */
export const parseCheckedLines = async (
  linesRaw: readonly AttendeeLineInput[],
): Promise<Result<ApiLine[], CreateRefusal>> =>
  parseCheckedLinesFrom(linesRaw, await getListingsById());

/** Parse and validate a create body. A body with invalid wire shape, an
 *  unknown listing, or an unknown status is refused before anything writes. */
export const parseCreateBody = (
  body: Record<string, unknown>,
): Promise<Result<ParsedApiCreate, Refusal>> =>
  withHeaderContact(
    CreateAttendeeBodySchema,
    body,
    () => "",
    async ({ contact, data }) => {
      const externalLinkRef =
        data.external_id !== undefined && data.external_source_id !== undefined
          ? { externalId: data.external_id, sourceId: data.external_source_id }
          : undefined;
      const { externalSource, listings, statuses } = await readPage({
        externalSource: externalSourceLinkPart(externalLinkRef),
        listings: allListingsPart(),
        statuses: attendeeStatusesPart(),
      });
      const statusId = resolveStatusFromList(
        data.status,
        statuses,
        () => publicDefaultStatusOf(statuses).id,
      );
      if (!statusId.ok) return statusId;
      const externalLink = resolveExternalSource(
        externalLinkRef,
        externalSource,
      );
      if (!externalLink.ok) return externalLink;
      const linesResult = parseCheckedLinesFrom(data.lines, byId(listings));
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
        data.answers,
        bookings.map(answerSlotOf),
        (answers) => ({
          ...contact,
          adjustments: data.adjustments ?? [],
          answers,
          bookings,
          created: data.created,
          externalLink: externalLink.value,
          lines,
          notifications: data.notifications ?? true,
          payments: data.payments ?? [],
          statusId: statusId.value,
          ticketToken: data.ticketToken,
        }),
      );
    },
  );
