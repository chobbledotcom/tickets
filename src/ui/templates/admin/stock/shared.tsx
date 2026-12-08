/** The parts that the stock location pages and the stock item pages share. */

import { t } from "#i18n";
import type { AdminRecordDestinationId } from "#shared/admin-surface/ids.ts";
import { adminPath } from "#shared/admin-surface.ts";
import type { Field } from "#shared/forms/field.ts";
import type { FieldValues } from "#shared/forms/values.ts";
import { requireValue } from "#shared/required-value.ts";
import { REVISION_FIELD } from "#shared/stock/revision.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { recordEditPanel } from "#templates/admin/admin-page.tsx";
import { groupedRecordFields } from "#templates/admin/resource-pages.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";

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
          revision={{ revision: row.revision, ...submitted }[REVISION_FIELD]}
        />
        {fields}
      </>,
    );

/** The status of a stock record, with one button for each event that the
 *  status takes. The form sends the revision that the page read. A status
 *  that takes no event shows no form. `kind` names the record in the catalog
 *  keys. */
export const StatusPanel = ({
  events,
  kind,
  route,
  row,
}: {
  events: readonly string[];
  kind: "item" | "location";
  route: "stockItemStatus" | "stockLocationStatus";
  row: {
    readonly id: number;
    readonly revision: number;
    readonly status: string;
  };
}): JSX.Element => (
  <>
    <h2>{t(`stock.${kind}.status`)}</h2>
    <p>{t(`stock.${kind}_status.${row.status}`)}</p>
    {events.length === 0 ? null : (
      <AdminPostForm
        action={adminPath(route, { id: row.id })}
        class="actions"
        layout="inline"
      >
        <RevisionInput revision={row.revision} />
        {events.map((event) => (
          <SubmitButton icon="arrow-right" name="event" value={event}>
            {t(`stock.${kind}.event.${event}`)}
          </SubmitButton>
        ))}
      </AdminPostForm>
    )}
  </>
);

/** A column that shows the word in one field of a row. `stem` is the
 *  catalog key before the word. A row with no word there shows a dash. */
export const wordColumn = <Key extends string>(
  label: string,
  stem: string,
  key: Key,
): TableColumn<Readonly<Record<Key, string | null>>> =>
  translatedTableColumn(label, (row) => {
    const word = row[key];
    return word === null ? "—" : t(`${stem}.${word}`);
  });
