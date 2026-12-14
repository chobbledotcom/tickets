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
import type { TableColumn } from "#shared/tables/column.ts";
import {
  defineTable,
  type TableDefinition,
} from "#shared/tables/definition.ts";
import { recordLinkColumn } from "#templates/admin/resource-pages.tsx";
import { wordColumn } from "#templates/admin/stock/shared.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";

/** One stock item choice offered by an Attach dropdown. */
export type StockItemChoice = Pick<StockItem, "id" | "name" | "sku">;

/** Format one stock item option in an Attach dropdown. */
export const formatStockItemChoice = ({ name, sku }: StockItemChoice): string =>
  [sku, name].join(" — ");

/** One table column showing a link's required quantity. */
export const quantityRequiredColumn = <Row,>(
  quantityOf: (row: Row) => number,
): TableColumn<Row> =>
  translatedTableColumn("stock.kit.quantity_required", (row) =>
    String(quantityOf(row)),
  );

export const stockIdentityColumns = <
  Row extends Pick<StockMemberSummary, "name" | "sku">,
>(
  idOf: (row: Row) => number,
): TableColumn<Row>[] => [
  translatedTableColumn("stock.item.sku", (row) => row.sku),
  recordLinkColumn("common.name", "stockItem", idOf, (row) => row.name),
];

const locationColumn = <
  Row extends Pick<StockMemberSummary, "locationPath">,
>(): TableColumn<Row> =>
  translatedTableColumn("stock.item.location", (row) => row.locationPath);

const itemStatusColumn = <
  Row extends Pick<StockMemberSummary, "status">,
>(): TableColumn<Row> =>
  wordColumn("stock.item.status", "stock.item_status", "status");

type StockRowCore = Pick<
  StockMemberSummary,
  "locationPath" | "name" | "sku" | "status"
>;

const makeStockColumns =
  <Base extends StockRowCore>(
    idOf: (row: Base) => number,
    tail: TableColumn<Base>,
    statusFirst = false,
  ) =>
  <Row extends Base>(): TableColumn<Row>[] =>
    [
      ...stockIdentityColumns<Base>(idOf),
      ...(statusFirst
        ? [itemStatusColumn<Base>(), locationColumn<Base>()]
        : [locationColumn<Base>(), itemStatusColumn<Base>()]),
      tail,
    ] as TableColumn<Row>[];

/** Identity, location, status, and quantity columns shared by stock item lists
 *  and pool member tables. */
export const stockItemSummaryColumns = makeStockColumns<
  StockRowCore & { readonly id: number; readonly quantity: number }
>(
  (row) => row.id,
  translatedTableColumn("stock.item.quantity", (row) => row.quantity),
);

/** Linked record name link plus required quantity columns for link tables. */
export const namedLinkColumns = <Row,>(
  labelKey: string,
  route: Parameters<typeof recordLinkColumn>[1],
  idOf: (row: Row) => number,
  nameOf: (row: Row) => string,
  quantityOf: (row: Row) => number,
): TableColumn<Row>[] => [
  recordLinkColumn(labelKey, route, idOf, nameOf),
  quantityRequiredColumn(quantityOf),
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

/** Linked stock shows the quantity that the parent needs. */
export const stockMemberColumns = makeStockColumns<
  StockMemberSummary & { readonly quantityRequired: number }
>(
  (row) => row.itemId,
  quantityRequiredColumn((row) => row.quantityRequired),
  true,
);

/** A read-only relationship table retains the record links but has no Detach column. */
export const stockLinkTable = <Row,>(
  columns: TableColumn<Row>[],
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
}: {
  attachAction: string;
  children?: JSX.Element;
  choices: readonly Choice[];
  extraFields?: JSX.Element;
  formatChoice?: (choice: Choice) => string;
  labels: LinkSectionLabels;
  rows: readonly Row[];
  table: TableDefinition<Row>;
}): JSX.Element => (
  <Panel title={t(labels.heading)}>
    {children}
    <TableOrEmpty emptyKey={labels.emptyKey} rows={rows} table={table} />
    {choices.length === 0 ? null : (
      <AdminPostForm action={attachAction} layout="inline">
        <label>
          {t(labels.choiceLabel)}
          <select name={labels.choiceFieldName} required>
            <option value="">{t(labels.choosePrompt)}</option>
            {choices.map((choice) => (
              <option value={choice.id}>{formatChoice(choice)}</option>
            ))}
          </select>
        </label>
        <label>
          {t("stock.kit.quantity_required")}
          <input min="1" name="quantityRequired" type="number" value="1" />
        </label>
        {extraFields}
        <SubmitButton icon="plus">{t(labels.attach)}</SubmitButton>
      </AdminPostForm>
    )}
  </Panel>
);
