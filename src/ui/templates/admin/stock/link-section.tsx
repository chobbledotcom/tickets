/**
 * Shared section and column helpers for stock item link panels (linked
 * listings and kit accessories) on a stock item's Edit tab.
 */

import type { StockItem } from "#db/stock/items.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import { STOCK_ITEM_MACHINE } from "#shared/stock/machines.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import type { TableDefinition } from "#shared/tables/definition.ts";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";

/** One table column showing a link's required quantity. */
export const quantityRequiredColumn = <Row,>(
  quantityOf: (row: Row) => number,
): TableColumn<Row> =>
  translatedTableColumn("stock.kit.quantity_required", (row) =>
    String(quantityOf(row)),
  );

/** One table column rendering a Detach POST form for a link row. */
export const detachLinkColumn = <Row,>(
  actionOf: (row: Row) => string,
  extraFields?: (row: Row) => JSX.Element,
): TableColumn<Row> =>
  translatedTableColumn("common.actions", (row) => (
    <AdminPostForm action={actionOf(row)} layout="inline">
      {extraFields?.(row)}
      <SubmitButton icon="trash-2">{t("stock.kit.detach")}</SubmitButton>
    </AdminPostForm>
  ));

/** Labels and form keys for one stock item link section. */
export type LinkSectionLabels = {
  readonly attach: string;
  readonly attachDestination:
    | "stockItemAccessoryAttach"
    | "stockItemListingAttach";
  readonly choiceFieldName: string;
  readonly choiceLabel: string;
  readonly choosePrompt: string;
  readonly empty: string;
  readonly heading: string;
};

/** One named choice in an Attach link dropdown. */
export type LinkOptionChoice = {
  readonly id: number;
  readonly name: string;
};

/** One link section on a stock item Edit tab: heading, empty state or table,
 *  and an inline Attach form hidden while retired or when no choices remain. */
export const StockItemLinkSection = <Row, Choice extends LinkOptionChoice>({
  choices,
  extraFields,
  formatChoice = (choice) => choice.name,
  item,
  labels,
  rows,
  table,
}: {
  choices: readonly Choice[];
  extraFields?: JSX.Element;
  formatChoice?: (choice: Choice) => string;
  item: Pick<StockItem, "id" | "status">;
  labels: LinkSectionLabels;
  rows: readonly Row[];
  table: TableDefinition<Row>;
}): JSX.Element => (
  <>
    <h2>{t(labels.heading)}</h2>
    {rows.length === 0 ? <p>{t(labels.empty)}</p> : renderTable(table, rows)}
    {STOCK_ITEM_MACHINE.deletable(item) || choices.length === 0 ? null : (
      <AdminPostForm
        action={adminPath(labels.attachDestination, { id: item.id })}
        layout="inline"
      >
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
