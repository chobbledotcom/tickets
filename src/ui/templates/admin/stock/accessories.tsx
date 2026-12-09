/**
 * Kit link panels on a stock item Edit tab. Shows accessories in this kit and
 * parent items that use this item.
 */

import type { StockItemKitMember } from "#db/stock/accessories.ts";
import type { StockItem } from "#db/stock/items.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { recordLinkColumn } from "#templates/admin/resource-pages.tsx";
import {
  detachLinkColumn,
  type LinkSectionLabels,
  quantityRequiredColumn,
  StockItemLinkSection,
} from "#templates/admin/stock/link-section.tsx";
import { wordColumn } from "#templates/admin/stock/shared.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";

/** One item choice offered by the Attach accessory dropdown. */
export type AttachableKitItem = Pick<StockItem, "id" | "name" | "sku">;

const yesNoText = (flag: boolean): string =>
  flag ? t("common.yes") : t("common.no");

/* jscpd:ignore-start -- static data, not code */
const KIT_LINK_LABELS: LinkSectionLabels = {
  attach: "stock.kit.attach",
  attachDestination: "stockItemAccessoryAttach",
  choiceFieldName: "accessoryItemId",
  choiceLabel: "stock.kit.accessory",
  choosePrompt: "stock.kit.choose_accessory",
  emptyKey: "stock.kit.none",
  heading: "stock.kit.accessories_heading",
};
/* jscpd:ignore-end */

const kitMemberTable = (fromSide: "accessory" | "parent") =>
  defineTable<StockItemKitMember>([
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
    translatedTableColumn("stock.kit.required_in_kit", (row) =>
      yesNoText(row.requiredInKit),
    ),
    translatedTableColumn("stock.kit.packed_inside", (row) =>
      yesNoText(row.packedInsideParent),
    ),
    detachLinkColumn(
      (row) =>
        adminPath("stockItemAccessoryDetach", {
          accessoryId: row.accessoryItemId,
          id: row.parentItemId,
        }),
      () => <input name="from" type="hidden" value={fromSide} />,
    ),
  ]);

const accessoriesTable = kitMemberTable("parent");
const parentsTable = kitMemberTable("accessory");

/** The kit sections rendered on one stock item's Edit tab. */
export const StockItemKitPanel = ({
  accessories,
  attachableChoices,
  item,
  parents,
}: {
  accessories: readonly StockItemKitMember[];
  attachableChoices: readonly AttachableKitItem[];
  item: Pick<StockItem, "id" | "status">;
  parents: readonly StockItemKitMember[];
}): JSX.Element => (
  <>
    <StockItemLinkSection
      choices={attachableChoices}
      extraFields={
        <>
          <label>
            <input name="requiredInKit" type="checkbox" value="true" />
            {t("stock.kit.required_in_kit")}
          </label>
          <label>
            <input name="packedInsideParent" type="checkbox" value="true" />
            {t("stock.kit.packed_inside")}
          </label>
        </>
      }
      formatChoice={(choice) => `${choice.sku} — ${choice.name}`}
      item={item}
      labels={KIT_LINK_LABELS}
      rows={accessories}
      table={accessoriesTable}
    />
    {parents.length === 0 ? null : (
      <>
        <h2>{t("stock.kit.parents_heading")}</h2>
        {renderTable(parentsTable, parents)}
      </>
    )}
  </>
);
