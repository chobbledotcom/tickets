/**
 * Admin templates for managing attendee statuses (owner-only settings page).
 *
 * The list page shows the statuses beside the create form. The delete pages
 * come from {@link recordDeletePage}. The edit form is a panel in the attendee
 * status entity page. Its fields derive from the status field list.
 */

import type { AttendeeStatus } from "#db/attendee-statuses.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import { adminPattern } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import { entityToFieldValues } from "#shared/forms/values.ts";
import { ORDERED_LISTS } from "#shared/ordered-lists.ts";
import { STATUS_FIELDS } from "#shared/records/status-fields.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { recordEditPanel } from "#templates/admin/admin-page.tsx";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import {
  type RecordDeleteSpec,
  recordDeletePage,
  recordName,
} from "#templates/admin/delete-page.tsx";
import { destinationNameColumn } from "#templates/admin/resource-pages.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { Badge } from "#templates/components/badge.tsx";
import { ProseIntro } from "#templates/components/prose-heading.tsx";
import { idOptions, SelectField } from "#templates/components/select-field.tsx";
import { renderListPartTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import { fieldsForm } from "#templates/fields/record-fields.ts";
import type { AdminSession } from "#types";

/** Render one row's flag badges. */
const statusBadges = (s: AttendeeStatus): JSX.Element => (
  <>
    {s.isPublicDefault && <Badge>{t("statuses.badge_public_default")}</Badge>}
    {s.isPaidDefault && <Badge>{t("statuses.badge_paid")}</Badge>}
    {s.isReservation && (
      <Badge>
        {t("statuses.badge_reservation", { amount: s.reservationAmount })}
      </Badge>
    )}
  </>
);

/** The attendee-status data columns. Ordering controls are added by the
 * shared table renderer. */
const statusColumns = (
  surface: AdminSurfaceContext,
): TableColumn<AttendeeStatus>[] => [
  destinationNameColumn("status", surface, "statusEdit"),
  translatedTableColumn("statuses.flags_header", (s) => statusBadges(s)),
];

/** The per-request status form, derived from the status field list. */
export const getStatusForm = fieldsForm(STATUS_FIELDS);

/** The values the status form draws: the stored row, or the values an edit
 *  sent before its refusal. */
const statusFormValues = (
  status: AttendeeStatus | undefined,
  values?: FormParams,
): Record<string, string | number | null> =>
  values === undefined
    ? entityToFieldValues(status, getStatusForm().fields, {})
    : values.toRenderValues();

/** The form boxes of the status fields. */
const statusFields = (
  status: AttendeeStatus | undefined,
  values?: FormParams,
): JSX.Element => (
  <Raw html={getStatusForm().render(statusFormValues(status, values))} />
);

/** What the status delete pages read from a status. The stock delete page
 *  and the retire page both start from it. */
const STATUS_DELETE: RecordDeleteSpec<AttendeeStatus> = { name: recordName };

/** Extra content below the delete heading. For a status with attendees, holds
 *  their count and the target statuses. For a default or last status, holds
 *  the blocking prerequisite shown above the confirmation. Null means delete
 *  proceeds directly. The route decides with the same predicate as the delete
 *  command. */
export type StatusRetire =
  | { blocked: string }
  | { count: number; others: readonly AttendeeStatus[] };

/** The parts of the delete page that the retire state adds. */
const retireParts = (
  retire: StatusRetire | null,
): Partial<RecordDeleteSpec<AttendeeStatus>> => {
  if (retire === null) return {};
  if ("blocked" in retire) return { children: () => <p>{retire.blocked}</p> };
  return {
    args: () => ({ count: retire.count }),
    children: () => (
      <label>
        {t("statuses.delete_reassign_label")}
        <SelectField
          name="reassignStatusId"
          options={[
            { label: t("statuses.delete_reassign_prompt"), value: "" },
            ...idOptions(retire.others, (other) => other.name),
          ]}
          required
          value=""
        />
      </label>
    ),
    paragraphs: ["warning", "confirm", "prompt"],
  };
};

/** The status delete page with type-the-name confirmation. When attendees hold
 *  the status, shows the count, a warning, and a required reassignment picker.
 *  When blocked, shows the blocking prerequisite above a confirmation that the
 *  save still refuses on submit. The picker posts `reassignStatusId` for the
 *  delete transaction. */
export const retireStatusDeletePage = (
  status: AttendeeStatus,
  retire: StatusRetire | null,
  session: AdminSession,
  error?: string,
): string =>
  recordDeletePage("statusDelete", {
    ...STATUS_DELETE,
    ...retireParts(retire),
  })(status, session, error);

/** The entity page's Edit tab, including rejected submitted values. */
export const AttendeeStatusEditPanel = ({
  status,
  error,
  values,
}: {
  status: AttendeeStatus;
  error?: string;
  values?: FormParams;
}): JSX.Element =>
  recordEditPanel("statusEdit", t("statuses.form_save_button"), {
    legend: t("common.status"),
  })(status.id, error, statusFields(status, values));

/** The Status tab: the list of statuses beside the create form. A refused
 *  create returns here with its submitted values. */
export const statusPages = {
  listPage: (
    statuses: AttendeeStatus[],
    session: AdminSession,
    success?: string,
    error?: string,
    values?: FormParams,
  ): string =>
    renderAdminPageSpec({
      body: (surface) => {
        const writable = !surface.isReadOnly;
        return (
          <div
            class={
              writable
                ? "settings-status-columns"
                : "settings-status-columns settings-status-columns--single"
            }
          >
            <section>
              <ProseIntro html={t("statuses.attendee_statuses_description")} />
              {statuses.length === 0
                ? null
                : renderListPartTable(
                    statusColumns(surface),
                    statuses,
                    ORDERED_LISTS.status.column(),
                    undefined,
                  )}
            </section>
            {writable ? (
              <section>
                <AdminSaveForm
                  action={adminPattern("statuses")}
                  legend={t("statuses.add.heading")}
                  submitIcon="plus"
                  submitLabel={t("statuses.add.submit")}
                >
                  {statusFields(undefined, values)}
                </AdminSaveForm>
              </section>
            ) : null}
          </div>
        );
      },
      flash: { error, success },
      guide: true,
      route: "statuses",
      session,
      title: t("terms.statuses"),
    }),
};
