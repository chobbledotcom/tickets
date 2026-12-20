/**
 * Shared section and column helpers for stock link panels (linked listings,
 * kit accessories, and a listing's Stock tab).
 */

import type { StockItemSummary } from "#db/stock/item-choices.ts";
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
import { wordColumn } from "#templates/admin/stock/shared.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { renderStackedTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";

/** One stock item choice offered by an Attach dropdown. */
export type StockItemChoice = Pick<StockItem, "id" | "name" | "sku">;

/** Format one stock item option in an Attach dropdown. */
export const formatStockItemChoice = ({ name, sku }: StockItemChoice): string =>
  [sku, name].join(" — ");

/** One table column showing a link's required quantity. */
export const quantityRequiredColumn = (labelKey: string) =>
  translatedTableColumn(labelKey, (row: { quantityRequired: number }) =>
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

const itemStatusColumn = wordColumn(
  "stock.item.status",
  "stock.item_status",
  "status",
);
const locationColumn = translatedTableColumn(
  "stock.item.location",
  (row: Pick<StockMemberSummary, "locationPath">) => row.locationPath,
);

export const stockItemSummaryColumns: readonly TableColumn<StockItemSummary>[] =
  [
    ...stockIdentityColumns<StockItemSummary>((row) => row.id),
    locationColumn,
    itemStatusColumn,
    translatedTableColumn("stock.item.quantity", (row) => row.quantity),
  ];

/** Linked stock shows the quantity that the parent needs. */
export const stockMemberColumns = <
  Row extends StockMemberSummary & { readonly quantityRequired: number },
>(
  labelKey: string,
): TableColumn<Row>[] => [
  ...stockIdentityColumns<Row>((row) => row.itemId),
  itemStatusColumn,
  locationColumn,
  quantityRequiredColumn(labelKey),
];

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
      <SubmitButton class="link-button" icon="x">
        {t("stock.kit.detach")}
      </SubmitButton>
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
  readonly quantityKey: string;
};

/** Render a linked-records table and an optional inline Attach form. */
export const LinkSection = <Row, Choice extends LinkOptionChoice>({
  attachAction,
  choices,
  extraFields,
  formatChoice = (choice) => choice.name,
  labels,
  rows,
  table,
}: {
  attachAction: string;
  choices: readonly Choice[];
  extraFields?: JSX.Element;
  formatChoice?: (choice: Choice) => string;
  labels: LinkSectionLabels;
  rows: readonly Row[];
  table: TableDefinition<Row>;
}): JSX.Element => (
  <Panel
    footer={
      choices.length === 0 ? null : (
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
            {t(labels.quantityKey)}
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
      )
    }
    title={t(labels.heading)}
  >
    {rows.length === 0 ? (
      <p>{t(labels.emptyKey)}</p>
    ) : (
      renderStackedTable(table, rows)
    )}
  </Panel>
);
