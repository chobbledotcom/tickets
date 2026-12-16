/**
 * The attendee-status record: its table, its one write rule, and its admin
 * surface. The status boundary owns the transaction that keeps the
 * single-default invariants. The rule owns the field checks both doors share.
 */

import {
  type AttendeeStatus,
  type AttendeeStatusSaveError,
  type AttendeeStatusWriteInput,
  attendeeStatusDeleteMessage,
  attendeeStatuses,
  attendeeStatusSaveMessage,
  attendeeStatusWrites,
  getAttendeeStatus,
} from "#db/attendee-statuses.ts";
import { tables } from "#db/select/tables.ts";
import { t } from "#i18n";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { STATUS_FIELDS } from "#shared/records/status-fields.ts";
import { validateReservationAmount } from "#shared/reservation-amount.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { DeleteVerdict, RecordShapeOf } from "#shared/rest/record.ts";
import {
  removeRowOrRefuse,
  resultWrites,
} from "#shared/rest/record-command.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";

/** The one status rule: a paid default that is never a reservation, and a
 * valid reservation amount. */
export const statusRule = (
  input: AttendeeStatusWriteInput,
): Result<AttendeeStatusWriteInput> => {
  if (input.isReservation && input.isPaidDefault) {
    return errorResult(t("statuses.error_paid_default_reservation"));
  }
  const amountError = input.isReservation
    ? validateReservationAmount(input.reservationAmount)
    : null;
  return amountError === null ? okResult(input) : errorResult(amountError);
};

export const statusRecord = defineNamedRowRecord<
  RecordShapeOf<AttendeeStatus, AttendeeStatusWriteInput>
>()({
  activityName: "Customer status",
  api: ADMIN_API_RESOURCES["attendee-statuses"],
  fields: STATUS_FIELDS,
  getAll: attendeeStatuses.getAll,
  load: getAttendeeStatus,
  nameLabel: "statuses.name_label",
  rule: statusRule,
  surface: "settingsStatuses",
  table: tables.attendee_statuses,
  write: resultWrites<
    AttendeeStatus,
    AttendeeStatusWriteInput,
    AttendeeStatusSaveError,
    DeleteVerdict
  >({
    create: (input) => attendeeStatusWrites.save(null, input),
    message: attendeeStatusSaveMessage,
    // The delete page sends the status that takes the held attendees.
    remove: removeRowOrRefuse({
      destroy: (status, input) =>
        // single-assignment-ignore: deletes attendee status row in database
        attendeeStatusWrites.delete(
          status.id,
          typeof input === "number" ? input : undefined,
        ),
      message: attendeeStatusDeleteMessage,
    }),
    transaction: "own",
    update: (id, input) => attendeeStatusWrites.save(id, input),
  }),
});
