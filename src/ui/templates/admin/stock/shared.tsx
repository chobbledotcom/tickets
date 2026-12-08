/** The parts that the stock location pages and the stock item pages share. */

import { t } from "#i18n";
import type { AdminRecordDestinationId } from "#shared/admin-surface/ids.ts";
import type { Field } from "#shared/forms/field.ts";
import type { FieldValues } from "#shared/forms/values.ts";
import { requireValue } from "#shared/required-value.ts";
import { REVISION_FIELD } from "#shared/stock/revision.ts";
import { recordEditPanel } from "#templates/admin/admin-page.tsx";
import { groupedRecordFields } from "#templates/admin/resource-pages.tsx";

/** The section of a stock field. Each stock field names one. */
export const sectionOf = (field: Field): string =>
  requireValue(field.section, `${field.name} names no section`);

/** The fields as the pages draw them: one fieldset for each section that
 *  the fields name. The section of a field is the catalog key of its legend. */
export const sectionedFields = (
  fields: readonly Field[],
  values?: FieldValues,
): JSX.Element => groupedRecordFields(fields, sectionOf, values);

/** The revision that the page read, as a form sends it back. */
export const RevisionInput = ({ revision }: { revision: number | string }) => (
  <input name={REVISION_FIELD} type="hidden" value={revision} />
);

/** The Edit tab of a stock record. The hidden revision names the row that
 *  the page read, so a save from a stale page is refused. */
export const revisionEditPanel =
  <Id extends AdminRecordDestinationId>(route: Id) =>
  (
    row: { readonly id: number; readonly revision: number },
    error: string | undefined,
    submitted: FieldValues | undefined,
    fields: JSX.Element,
  ): JSX.Element =>
    recordEditPanel(route, t("common.save_changes"), { layout: "sections" })(
      row.id,
      error,
      <>
        <RevisionInput
          revision={
            submitted === undefined
              ? row.revision
              : (submitted[REVISION_FIELD] ?? "")
          }
        />
        {fields}
      </>,
    );
