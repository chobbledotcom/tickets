/** Domain validation for PUT /api/admin/attendees/:attendeeId after the wire
 *  schema (`UpdateAttendeeBodySchema`) accepts the JSON shape. Every field is
 *  optional, and an omitted field keeps its stored value. Create-only fields
 *  (`created`, `external_id`, `external_source_id`, `notifications`,
 *  `ticketToken`) are refused by the schema. */

import type { DesiredListingLine } from "#db/attendee-types.ts";
import {
  type ExistingLine,
  type RemovedLineAnswers,
  removedLineAnswersFor,
} from "#db/attendees/atomic-update.ts";
import type { AttendeeAnswerSet } from "#db/questions/attendee-answers/save.ts";
import { desiredLinesFromExisting } from "#features/servicing/rules.ts";
import type { CreateReceipts } from "#shared/checkout-complete.ts";
import type { Refusal } from "#shared/param-faults.ts";
import { okResult, type Result } from "#shared/result.ts";
import type { Attendee, ContactInfo } from "#types";
import { answerSlotOf } from "./answer-slots.ts";
import { withApiAnswers } from "./api-answers.ts";
import { namedLines } from "./api-lines.ts";
import {
  type CreateRefusal,
  parseCheckedLines,
  resolveStatusId,
  withHeaderContact,
} from "./api-parse.ts";
import {
  type AttendeeLineInput,
  UpdateAttendeeBodySchema,
} from "./api-schema.ts";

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

/** The lines the attendee holds after the update, or the refusal. */
const parseDesiredLines = async (
  raw: readonly AttendeeLineInput[] | undefined,
  existing: ExistingLine[],
): Promise<Result<DesiredListingLine[], CreateRefusal>> => {
  if (raw === undefined) return okResult(desiredLinesFromExisting(existing));
  const lines = await parseCheckedLines(raw);
  return lines.ok ? okResult(namedLines(lines.value, existing)) : lines;
};

/** Parse and validate an update body. Nothing is written when any field is
 *  refused. */
export const parseUpdateBody = (
  body: Record<string, unknown>,
  { attendee, existing }: AttendeeToUpdate,
): Promise<Result<ParsedApiUpdate, Refusal>> =>
  withHeaderContact(
    UpdateAttendeeBodySchema,
    body,
    (key) => attendee[key],
    async ({ contact, data }) => {
      const statusId = await resolveStatusId(
        data.status,
        () => attendee.status_id,
      );
      if (!statusId.ok) return statusId;
      const desired = await parseDesiredLines(data.lines, existing);
      if (!desired.ok) return desired;
      return withApiAnswers(
        data.answers,
        desired.value.map(answerSlotOf),
        (answers) => ({
          answers,
          contact,
          desired: desired.value,
          receipts: {
            adjustments: data.adjustments ?? [],
            payments: data.payments ?? [],
          },
          removedLineAnswers: removedLineAnswersFor(
            data.deleteRemovedAnswers ?? false,
          ),
          statusId: statusId.value,
        }),
      );
    },
  );
