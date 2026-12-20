import {
  type AttendeeStatus,
  type AttendeeStatusWriteInput,
  attendeeStatusDeleteMessage,
  attendeeStatusOrder,
  heldAttendeeCount,
  statusDeleteProspects,
} from "#db/attendee-statuses.ts";
import { defineAdminRoutes, recordRoutes } from "#routes/admin/route-tables.ts";
import { htmlResponse } from "#routes/response.ts";
import { getFlash } from "#shared/flash-context.ts";
import { orderedListRoutes } from "#shared/ordered-list-routes.ts";
import { ORDERED_LISTS } from "#shared/ordered-lists.ts";
import { STATUS_FIELDS } from "#shared/records/status-fields.ts";
import { statusRecord } from "#shared/records/statuses.ts";
import { formFieldsInput } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import {
  getStatusForm,
  retireStatusDeletePage,
  type StatusRetire,
  statusPages,
} from "#templates/admin/settings/statuses.tsx";
import { attendeeStatusPage } from "./status-page.ts";

/** The status fields the form shows. The reservation amount applies only to
 *  a reservation, so the input leaves it out for any other status. The
 *  stored column keeps its value: its zero on a new row, the stored amount
 *  on an update. */
const statusInput = (
  values: Record<(typeof STATUS_FIELDS)[number]["key"], string>,
): AttendeeStatusWriteInput =>
  formFieldsInput(
    STATUS_FIELDS,
    values,
    new Set(
      STATUS_FIELDS.filter(
        (field) =>
          field.key !== "reservationAmount" || values.isReservation === "1",
      ).map((field) => field.key),
    ),
  );

/** The reassign choice a deletable status attendees hold needs, or null when
 *  nothing holds and the delete can proceed as it stands. */
const reassignChoice = async (
  id: number,
  others: readonly AttendeeStatus[],
): Promise<StatusRetire | null> => {
  const count = await heldAttendeeCount(id);
  return count === 0 ? null : { count, others };
};

const pages = recordPages(statusRecord, {
  deleteInput: (form) => form.getOptionalInt("reassignStatusId") ?? undefined,
  form: getStatusForm(),
  renderCreateError: async (session, form, error, status) =>
    htmlResponse(
      statusPages.listPage(
        await statusRecord.getAll(),
        session,
        undefined,
        error,
        form,
      ),
      status,
    ),
  renderDelete: async (status, session, error) => {
    const prospects = await statusDeleteProspects(status.id);
    const retire = prospects.blocker
      ? { blocked: attendeeStatusDeleteMessage(prospects.blocker) }
      : await reassignChoice(status.id, prospects.others);
    return retireStatusDeletePage(status, retire, session, error);
  },
  renderEditError: attendeeStatusPage.renderEditError,
  renderList: (statuses, session, success) =>
    statusPages.listPage(statuses, session, success, getFlash().error),
  singular: "Status",
  toInput: statusInput,
  updateSavePath: (id) => `/admin/settings/statuses/${id}`,
});

const statusOrder = orderedListRoutes(ORDERED_LISTS.status, {
  order: attendeeStatusOrder,
  rows: () => statusRecord.getAll(),
});

export const adminHandlers = defineAdminRoutes({
  ...recordRoutes(statusRecord, pages, attendeeStatusPage),
  ...statusOrder,
});
