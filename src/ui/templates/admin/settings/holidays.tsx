/**
 * Admin holiday management page templates.
 *
 * The list page opens with the create form. The delete page comes from
 * {@link recordDeletePage}. The edit form is a panel in the holiday entity
 * page. {@link HolidayTable} stays as a standalone export because the
 * dashboard renders it outside the resource list shell.
 */

import type { Holiday } from "#db/holidays.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import {
  adminDestinationAllowed,
  adminPath,
  adminPattern,
} from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import type { FormRenderValuesFor } from "#shared/forms/definition.ts";
import { entityToFieldValues } from "#shared/forms/values.ts";
import { HOLIDAY_FIELDS } from "#shared/records/holiday-fields.ts";
import { adminSurfaceContext } from "#shared/site-features.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { recordEditPanel } from "#templates/admin/admin-page.tsx";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { recordDeletePage, recordName } from "#templates/admin/delete-page.tsx";
import { fieldTableColumns } from "#templates/admin/field-columns.tsx";
import { catalogParagraph } from "#templates/admin/resource-pages.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import {
  renderListPartTable,
  renderTable,
} from "#templates/components/table.tsx";
import { getHolidayForm } from "#templates/fields/admin.ts";
import type { AdminSession } from "#types";

/** Columns for the holidays table, in the order the holiday fields
 *  declare. Names link to the holiday page only when the viewer can edit it. */
const holidayColumns = (surface: AdminSurfaceContext): TableColumn<Holiday>[] =>
  fieldTableColumns(
    HOLIDAY_FIELDS,
    adminDestinationAllowed("holidayEdit", surface)
      ? (holiday) => adminPath("holiday", { id: holiday.id })
      : null,
  );

/** Shared holidays table used by the holiday settings page and dashboard. */
export const HolidayTable = ({
  holidays,
  scrollClass,
  surface,
}: {
  holidays: Holiday[];
  scrollClass: string;
  surface: AdminSurfaceContext;
}): string =>
  String(
    renderTable(defineTable(holidayColumns(surface)), holidays, {
      scrollClass,
    }),
  );

/** Holiday create/edit form values. */
const holidayToFieldValues = (
  holiday?: Holiday,
): Record<string, string | number | null> =>
  entityToFieldValues(holiday, getHolidayForm().fields, {});

type HolidayRenderValues = FormRenderValuesFor<
  ReturnType<typeof getHolidayForm>["fields"]
>;

/** The entity page's Edit tab. Submitted values can replace the stored values
 * when a rejected POST is rendered in place. */
/* jscpd:ignore-start -- declarative shared-factory record pages specs */
export const HolidayEditPanel = ({
  holiday,
  error,
  values,
}: {
  holiday: Holiday;
  error?: string;
  values?: HolidayRenderValues;
}): JSX.Element =>
  recordEditPanel("holidayEdit", t("common.save_changes"), {
    legend: holiday.name,
  })(
    holiday.id,
    error,
    <Raw
      html={getHolidayForm().render(values ?? holidayToFieldValues(holiday))}
    />,
  );

/** The Holidays tab: the create form, then the holiday table. A refused
 *  create returns here with its submitted values. */
export const holidayPages = {
  listPage: (
    holidays: Holiday[],
    session: AdminSession,
    success?: string,
    error?: string,
    values?: FormParams,
  ): string => {
    const surface = adminSurfaceContext(session.adminLevel);
    return renderAdminPageSpec({
      body: (
        <>
          {!surface.isReadOnly ? (
            <AdminSaveForm
              action={adminPattern("holidays")}
              legend={t("holidays.add.heading")}
              submitIcon="plus"
              submitLabel={t("holidays.add.submit")}
            >
              <Raw html={getHolidayForm().render(values?.toRenderValues())} />
            </AdminSaveForm>
          ) : null}
          {holidays.length === 0
            ? catalogParagraph("holidays.no_holidays")
            : renderListPartTable(
                holidayColumns(surface),
                holidays,
                undefined,
                undefined,
              )}
        </>
      ),
      flash: { error, success },
      guide: true,
      route: "holidays",
      session,
      title: t("terms.holidays"),
    });
  },
};
/* jscpd:ignore-end */

export const holidayDeletePage = recordDeletePage<Holiday>("holidayDelete", {
  args: (holiday) => ({ end: holiday.endDate, start: holiday.startDate }),
  name: recordName,
});
