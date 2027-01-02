/** The parts that the stock location pages and the stock item pages share. */

import { t } from "#i18n";
import { type Child, SafeHtml } from "#jsx/jsx-runtime.ts";
import type { AdminRecordDestinationId } from "#shared/admin-surface/ids.ts";
import { adminPath } from "#shared/admin-surface/index.ts";
import type { Field } from "#shared/forms/field.ts";
import type { FieldValues } from "#shared/forms/values.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  allowedItemEvents,
  type StockItemStatus,
  type StockLocationStatus,
} from "#shared/stock/machines.ts";
import { UNIT_QUANTITY, UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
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
  type StatItem,
  StatStrip,
} from "#templates/components/dashboard.tsx";
import {
  quantityColumn,
  translatedTableColumn,
  translatedTableHeader,
} from "#templates/components/translated-table-column.ts";
import { catalogLabel } from "#templates/fields/picklist-options.ts";

export const stockDetails = (
  kind: "item" | "location",
  identifier: string,
  ...facts: KeyValueItem[]
) => ({
  items: [
    {
      label: t(kind === "item" ? "stock.item.sku" : "stock.location.path"),
      value: identifier,
    },
    ...facts,
  ],
  title: t(`stock.${kind}.section.details`),
});

export const StockRecordSheet = ({
  children,
  details,
  name,
  stats,
}: {
  children: Child;
  details?: ReturnType<typeof stockDetails>;
  name: string;
  stats: readonly StatItem[];
}): JSX.Element => (
  <RecordSheet
    className="stock-record"
    document={children}
    sidebar={
      <>
        <div class="record-sheet-identity">
          <h2>{name}</h2>
        </div>
        <StatStrip items={stats} />
        {details && (
          <Panel title={details.title}>
            <KeyValueList items={details.items} />
          </Panel>
        )}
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
      kind: "item";
      row: StatusRow<StockItemStatus> & { quantity: number };
      held: boolean;
      onHand: number;
    }
  | { kind: "location"; row: StatusRow<StockLocationStatus> };

const STATUS_PANEL = {
  item: {
    eventsFrom: allowedItemEvents,
    route: "stockItemStatus",
  },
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
      ? STATUS_PANEL.item.eventsFrom(props.row, props.onHand, props.held)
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
          <SubmitButton
            class="secondary"
            icon="arrow-right"
            name="event"
            value={event}
          >
            {t(`stock.${kind}.event.${event}`)}
          </SubmitButton>
        ))}
      </AdminPostForm>
    </Panel>
  );
};

export const StockQuantity = ({
  label,
  limit,
  trackingMode,
  value,
}: {
  label: string;
  limit: number;
  trackingMode: string;
  value?: string | null;
}) =>
  trackingMode === UNIT_TRACKING_MODE ? (
    <input name="quantity" type="hidden" value={UNIT_QUANTITY} />
  ) : (
    <label>
      {label}
      <input
        max={limit}
        min={UNIT_QUANTITY}
        name="quantity"
        required
        type="number"
        value={value ?? UNIT_QUANTITY}
      />
    </label>
  );

export const stockCountColumn = <Key extends string>(
  label: string,
  key: Key,
  tooltipKey?: string,
): TableColumn<Readonly<Record<Key, number>>> =>
  quantityColumn(
    label,
    (row) => row[key],
    tooltipKey ? { headerTitle: translatedTableHeader(tooltipKey) } : undefined,
  );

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
