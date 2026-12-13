/** Body parsing for PUT /api/admin/attendees/:attendeeId. Every field is
 * optional, and a field the body leaves out keeps its stored value. `payments`
 * and `adjustments` are the complete lists, in the shape the create takes.
 * `ticketToken` and `created` name the booking, so an update refuses both.
 * Pure data-in/data-out. The route owns the writes. */

import { attendeeStatuses } from "#db/attendee-statuses.ts";
import type { DesiredListingLine } from "#db/attendee-types.ts";
import {
  type ExistingLine,
  type RemovedLineAnswers,
  removedLineAnswersFor,
} from "#db/attendees/atomic-update.ts";
import { desiredLinesFromExisting } from "#db/attendees/servicing-rules.ts";
import type { AttendeeAnswerSet } from "#db/questions/attendee-answers/save.ts";
import { parseReceipts } from "#shared/booking-inputs.ts";
import type { CreateReceipts } from "#shared/checkout-complete.ts";
import { paramFault } from "#shared/param-faults.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { Attendee, ContactInfo } from "#types";
import { withApiAnswers } from "./api-attendee-answers.ts";
import type { AttendeeBody } from "./api-attendee-body.ts";
import { namedLines } from "./api-attendee-lines.ts";
import {
  type CreateRefusal,
  parseCheckedLines,
  parseContact,
  parseFlag,
  readLinesArray,
  resolveStatusId,
} from "./api-attendees-parse.ts";
import { answerSlotOf } from "./attendee-answer-slots.ts";

/** The attendee as an update reads it: the decrypted row and its lines. */
export type AttendeeToUpdate = {
  attendee: Attendee;
  existing: ExistingLine[];
};

/** The validated update body. */
export type ParsedApiUpdate = {
  /** The answers to store, or null to leave the stored answers alone. */
  answers: AttendeeAnswerSet | null;
  contact: ContactInfo;
  desired: DesiredListingLine[];
  /** The complete lists of payments received and of adjustments. */
  receipts: CreateReceipts;
  /** Whether the update can delete the answers of a line that it removes. */
  removedLineAnswers: RemovedLineAnswers;
  statusId: number | null;
};

/** The fields that name the booking. An update never changes them. */
const FIXED_FIELDS = ["created", "ticketToken"] as const;

/** The status the attendee holds after the update: the named one, or the
 *  stored one when the body names none. */
const parseStatusId = async (
  status: unknown,
  attendee: Attendee,
): Promise<Result<number | null, CreateRefusal>> => {
  if (status === undefined) return okResult(attendee.status_id);
  if (typeof status !== "string" || status === "") {
    return errorResult(paramFault("text", "status", "must be text"));
  }
  return resolveStatusId(status, await attendeeStatuses.getAll());
};

/** The lines the attendee holds after the update, or the refusal. */
const parseDesiredLines = async (
  raw: unknown,
  existing: ExistingLine[],
): Promise<Result<DesiredListingLine[], CreateRefusal>> => {
  if (raw === undefined) return okResult(desiredLinesFromExisting(existing));
  const array = readLinesArray(raw);
  if (!array.ok) return array;
  const lines = await parseCheckedLines(array.value);
  return lines.ok ? okResult(namedLines(lines.value, existing)) : lines;
};

/** Parse and validate an update body. Nothing is written when any field is
 *  refused. */
export const parseUpdateBody = async (
  body: AttendeeBody,
  { attendee, existing }: AttendeeToUpdate,
): Promise<Result<ParsedApiUpdate, CreateRefusal>> => {
  const fixed = FIXED_FIELDS.find((field) => body[field] !== undefined);
  if (fixed !== undefined) {
    return errorResult(paramFault("fixed", fixed, "cannot be changed"));
  }
  const contact = parseContact({ ...attendee, ...body });
  if (!contact.ok) return contact;
  const statusId = await parseStatusId(body.status, attendee);
  if (!statusId.ok) return statusId;
  const received = parseReceipts(body.payments, body.adjustments);
  if (!received.ok) return received;
  const taxableAt = received.value.adjustments.findIndex(
    (adjustment) => adjustment.taxable === true,
  );
  if (taxableAt >= 0) {
    return errorResult(
      paramFault(
        "taxable",
        `adjustments[${taxableAt}].taxable`,
        "only applies when a booking is created",
      ),
    );
  }
  const desired = await parseDesiredLines(body.lines, existing);
  if (!desired.ok) return desired;
  const deleteAnswers = parseFlag(
    "deleteRemovedAnswers",
    false,
  )(body.deleteRemovedAnswers);
  if (!deleteAnswers.ok) return deleteAnswers;
  return withApiAnswers(
    body.answers,
    desired.value.map(answerSlotOf),
    (answers) => ({
      answers,
      contact: contact.value,
      desired: desired.value,
      receipts: received.value,
      removedLineAnswers: removedLineAnswersFor(deleteAnswers.value),
      statusId: statusId.value,
    }),
  );
};
