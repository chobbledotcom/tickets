/**
 * Shared section and column helpers for stock link panels (linked listings,
 * kit accessories, and a listing's Stock tab).
 */

import type { StockItem } from "#db/stock/items.ts";
import type { StockMemberSummary } from "#db/stock/link-writes.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import { STOCK_ITEM_MACHINE } from "#shared/stock/machines.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import type { TableDefinition } from "#shared/tables/definition.ts";
import { recordLinkColumn } from "#templates/admin/resource-pages.tsx";
import { wordColumn } from "#templates/admin/stock/shared.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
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

/** The shared leading columns of any table of linked stock items. */
export const stockMemberColumns = <
  Row extends StockMemberSummary & { readonly quantityRequired: number },
>(): TableColumn<Row>[] => [
  translatedTableColumn("stock.item.sku", (row) => row.sku),
  recordLinkColumn(
    "common.name",
    "stockItem",
    (row) => row.itemId,
    (row) => row.name,
  ),
  wordColumn("stock.item.status", "stock.item_status", "status"),
  translatedTableColumn("stock.item.location", (row) => row.locationPath),
  quantityRequiredColumn((row) => row.quantityRequired),
];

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

/** Labels and destination for a link section on a stock item's Edit tab. */
export type StockItemLinkSectionLabels = LinkSectionLabels & {
  readonly attachDestination:
    | "stockItemAccessoryAttach"
    | "stockItemListingAttach";
};

/** One named choice in an Attach link dropdown. */
export type LinkOptionChoice = {
  readonly id: number;
  readonly name: string;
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
  attachAction: string | null;
  choices: readonly Choice[];
  extraFields?: JSX.Element;
  formatChoice?: (choice: Choice) => string;
  labels: LinkSectionLabels;
  rows: readonly Row[];
  table: TableDefinition<Row>;
}): JSX.Element => (
  <>
    <h2>{t(labels.heading)}</h2>
    {rows.length === 0 ? <p>{t(labels.emptyKey)}</p> : renderTable(table, rows)}
    {attachAction === null || choices.length === 0 ? null : (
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
  </>
);

/** Render a link section on a stock item's Edit tab, hiding Attach when retired. */
export const StockItemLinkSection = <Row, Choice extends LinkOptionChoice>({
  item,
  labels,
  ...rest
}: Omit<
  Parameters<typeof LinkSection<Row, Choice>>[0],
  "attachAction" | "labels"
> & {
  item: Pick<StockItem, "id" | "status">;
  labels: StockItemLinkSectionLabels;
}): JSX.Element => (
  <LinkSection
    {...rest}
    attachAction={
      STOCK_ITEM_MACHINE.deletable(item)
        ? null
        : adminPath(labels.attachDestination, { id: item.id })
    }
    labels={labels}
  />
);
