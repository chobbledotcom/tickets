// effects: pure
/** The parts that the stock location pages and the stock item pages share. */

import { t } from "#i18n";
import { type Child, SafeHtml } from "#jsx/jsx-runtime.ts";
import type { AdminRecordDestinationId } from "#shared/admin-surface/ids.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { formatDateRangeLabel } from "#shared/date-labels.ts";
import type { Field } from "#shared/forms/field.ts";
import type { FieldValues } from "#shared/forms/values.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { requireValue } from "#shared/required-value.ts";
import type { StockBookingDates } from "#shared/stock/allocations.ts";
import type {
  StockItemEvent,
  StockItemStatus,
  StockLocationStatus,
} from "#shared/stock/machines.ts";
import { REVISION_FIELD } from "#shared/stock/revision.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { recordEditPanel } from "#templates/admin/admin-page.tsx";
import { groupedRecordFields } from "#templates/admin/resource-pages.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import {
  type KeyValueItem,
  KeyValueList,
  Panel,
  RecordSheet,
} from "#templates/components/dashboard.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import { catalogLabel } from "#templates/fields/picklist-options.ts";

export const itemStatusWord = catalogLabel("stock.item_status");

export const attendeeStockHref = (attendeeId: number): string =>
  adminPath(isReadOnly() ? "attendee" : "attendeeStock", { attendeeId });

export const allocationDateText = ({
  endAt,
  listingDate,
  startAt,
}: StockBookingDates): string =>
  startAt ? formatDateRangeLabel(startAt, endAt) : listingDate;

export const StockRecordSheet = ({
  children,
  facts,
  name,
}: {
  children: Child;
  facts: readonly KeyValueItem[];
  name: string;
}): JSX.Element => (
  <RecordSheet
    document={children}
    sidebar={
      <>
        <h2>{name}</h2>
        <KeyValueList items={facts} />
      </>
    }
  />
);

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

type StatusRow<Status extends string> = {
  readonly id: number;
  readonly revision: number;
  readonly status: Status;
};

type StatusPanelProps =
  | {
      allowedEvents: readonly StockItemEvent[];
      kind: "item";
      row: StatusRow<StockItemStatus>;
    }
  | { kind: "location"; row: StatusRow<StockLocationStatus> };

const STATUS_PANEL = {
  item: { route: "stockItemStatus" },
  location: {
    eventsFrom: STOCK_SYSTEM.machines.location.eventsFrom,
    route: "stockLocationStatus",
  },
} as const;

/** The status of a stock record, with one button for each event that the
 *  status takes. The form sends the revision that the page read. A status
 *  that takes no event shows no form. */
export const StatusPanel = (props: StatusPanelProps): JSX.Element => {
  const { kind, row } = props;
  if (isReadOnly()) return new SafeHtml("");
  const route = STATUS_PANEL[kind].route;
  const events: readonly string[] =
    props.kind === "item"
      ? props.allowedEvents
      : STATUS_PANEL.location.eventsFrom(props.row.status);
  if (events.length === 0) return new SafeHtml("");
  return (
    <Panel title={t(`stock.${kind}.status`)}>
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
    </Panel>
  );
};

/** A column that shows the catalog word for one field of a row. `stem` is the
 *  catalog key before the word. */
export const wordColumn = <Key extends string>(
  label: string,
  stem: string,
  key: Key,
): TableColumn<Readonly<Record<Key, string>>> => {
  const word = catalogLabel(stem);
  return translatedTableColumn(label, (row) => word(row[key]));
};
