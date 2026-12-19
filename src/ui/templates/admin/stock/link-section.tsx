// effects: pure
/**
 * Shared section and column helpers for stock link panels (linked listings,
 * kit accessories, and a listing's Stock tab).
 */

import type { StockItem } from "#db/stock/items.ts";
import type {
  LinkOptionChoice,
  StockMemberSummary,
} from "#db/stock/link-writes.ts";
import { t } from "#i18n";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { MAX_STOCK_LINK_QUANTITY } from "#shared/stock/primitives.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import {
  defineTable,
  type TableDefinition,
} from "#shared/tables/definition.ts";
import { recordLinkColumn } from "#templates/admin/resource-pages.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import {
  blankThenIdOptions,
  SelectField,
} from "#templates/components/select-field.tsx";
import { renderTable } from "#templates/components/table.tsx";
import {
  translatedTableColumn,
  wordColumn,
} from "#templates/components/translated-table-column.ts";

/** One stock item choice offered by an Attach dropdown. */
export type StockItemChoice = Pick<StockItem, "id" | "name" | "sku">;

const quantityRequiredColumn: TableColumn<{
  readonly quantityRequired: number;
}> = translatedTableColumn("stock.kit.quantity_required", (row) =>
  String(row.quantityRequired),
);

const stockIdentityColumns = <
  Row extends Pick<StockMemberSummary, "name" | "sku">,
>(
  idOf: (row: Row) => number,
): TableColumn<Row>[] => [
  translatedTableColumn("stock.item.sku", (row) => row.sku),
  recordLinkColumn("common.name", "stockItem", idOf, (row) => row.name),
];

const locationColumn: TableColumn<Pick<StockMemberSummary, "locationPath">> =
  translatedTableColumn("stock.item.location", (row) => row.locationPath);

const itemStatusColumn: TableColumn<Pick<StockMemberSummary, "status">> =
  wordColumn("stock.item.status", "stock.item_status", "status");

type StockRowCore = Pick<
  StockMemberSummary,
  "locationPath" | "name" | "sku" | "status"
>;

/** Identity, location, status, and quantity columns shared by stock item lists
 *  and pool member tables. */
export const stockItemSummaryColumns: readonly TableColumn<
  StockRowCore & { readonly id: number; readonly quantity: number }
>[] = [
  ...stockIdentityColumns<StockRowCore & { readonly id: number }>(
    (row) => row.id,
  ),
  locationColumn,
  itemStatusColumn,
  translatedTableColumn("stock.item.quantity", (row) => row.quantity),
];

/** Linked stock shows the quantity that the parent needs. */
export const stockMemberColumns: readonly TableColumn<
  StockMemberSummary & { readonly quantityRequired: number }
>[] = [
  ...stockIdentityColumns<StockMemberSummary>((row) => row.itemId),
  itemStatusColumn,
  locationColumn,
  quantityRequiredColumn,
];

/** Linked record name link plus required quantity columns for link tables. */
export const namedLinkColumns = <
  Row extends { readonly quantityRequired: number },
>(
  labelKey: string,
  route: Parameters<typeof recordLinkColumn>[1],
  idOf: (row: Row) => number,
  nameOf: (row: Row) => string,
): TableColumn<Row>[] => [
  recordLinkColumn(labelKey, route, idOf, nameOf),
  quantityRequiredColumn,
];

/** Props shared by tables that fall back to an empty-state paragraph. */
export type TableRowsProps<Row> = {
  readonly rows: readonly Row[];
  readonly table: TableDefinition<Row>;
};

/** Render `table` when `rows` is non-empty, or a translated empty paragraph. */
export const TableOrEmpty = <Row,>({
  emptyKey,
  rows,
  table,
}: TableRowsProps<Row> & { readonly emptyKey: string }): JSX.Element =>
  rows.length === 0 ? <p>{t(emptyKey)}</p> : renderTable(table, rows);

/** Render a `Panel` containing a table (flush when rows exist) or empty copy. */
export const TablePanel = <Row,>({
  emptyKey,
  rows,
  table,
  titleKey,
}: TableRowsProps<Row> & {
  readonly emptyKey?: string;
  readonly titleKey: string;
}): JSX.Element => (
  <Panel flush={rows.length > 0} title={t(titleKey)}>
    {emptyKey === undefined ? (
      renderTable(table, rows)
    ) : (
      <TableOrEmpty emptyKey={emptyKey} rows={rows} table={table} />
    )}
  </Panel>
);

/** Build a table that appends `action` only when the site is writable. */
export const defineWritableActionTable = <Row,>(
  columns: readonly TableColumn<Row>[],
  action: TableColumn<Row>,
): TableDefinition<Row> =>
  defineTable(isReadOnly() ? columns : [...columns, action]);

/** A read-only relationship table retains the record links but has no Detach column. */
export const stockLinkTable = <Row,>(
  columns: readonly TableColumn<Row>[],
  detach: TableColumn<Row>,
) => {
  const read = defineTable(columns);
  const write = defineTable([...columns, detach]);
  return () => (isReadOnly() ? read : write);
};

/** One table column rendering a Detach POST form for a link row. */
export const detachLinkColumn = <Row,>(
  actionOf: (row: Row) => string,
  fromSide?: string,
): TableColumn<Row> =>
  translatedTableColumn("common.actions", (row) => (
    <AdminPostForm action={actionOf(row)} layout="inline">
      {fromSide === undefined ? null : (
        <input name="from" type="hidden" value={fromSide} />
      )}
      <SubmitButton icon="trash-2">{t("stock.kit.detach")}</SubmitButton>
    </AdminPostForm>
  ));

/** Labels and form keys for one link section. */
export type LinkSectionLabels = {
  readonly attach: string;
  readonly choiceFieldName: string;
  readonly choiceLabel: string;
  readonly choosePrompt: string;
  readonly emptyKey: string;
  readonly heading: string;
};

/** Render a linked-records table and an optional inline Attach form. */
export const LinkSection = <Row, Choice extends LinkOptionChoice>({
  attachAction,
  children,
  choices,
  extraFields,
  formatChoice = (choice) => choice.name,
  labels,
  rows,
  table,
}: TableRowsProps<Row> & {
  attachAction: string;
  children?: JSX.Element;
  choices: readonly Choice[];
  extraFields?: JSX.Element;
  formatChoice?: (choice: Choice) => string;
  labels: LinkSectionLabels;
}): JSX.Element => (
  <Panel title={t(labels.heading)}>
    {children}
    <TableOrEmpty emptyKey={labels.emptyKey} rows={rows} table={table} />
    {choices.length === 0 ? null : (
      <AdminPostForm action={attachAction} layout="inline">
        <label>
          {t(labels.choiceLabel)}
          <SelectField
            name={labels.choiceFieldName}
            options={blankThenIdOptions(
              t(labels.choosePrompt),
              choices,
              formatChoice,
            )}
            required
            value=""
          />
        </label>
        <label>
          {t("stock.kit.quantity_required")}
          <input
            max={MAX_STOCK_LINK_QUANTITY}
            min="1"
            name="quantityRequired"
            type="number"
            value="1"
          />
        </label>
        {extraFields}
        <SubmitButton icon="plus">{t(labels.attach)}</SubmitButton>
      </AdminPostForm>
    )}
  </Panel>
);
