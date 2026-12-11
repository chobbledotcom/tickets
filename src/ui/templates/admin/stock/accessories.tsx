/**
 * Kit link panels on a stock item Edit tab. Shows accessories in this kit and
 * parent items that use this item.
 */

import type { StockItemKitMember } from "#db/stock/accessories.ts";
import type { StockItem } from "#db/stock/items.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import type { KitRollup } from "#shared/stock/kit-rollup.ts";
import { defineTable } from "#shared/tables/definition.ts";
import {
  detachLinkColumn,
  formatStockItemChoice,
  type StockItemChoice,
  StockItemLinkSection,
  type StockItemLinkSectionLabels,
  stockMemberColumns,
} from "#templates/admin/stock/link-section.tsx";
import { KitSummaryPanel } from "#templates/admin/stock/metrics.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";

const yesNoText = (flag: boolean): string =>
  flag ? t("common.yes") : t("common.no");

/* jscpd:ignore-start -- static data, not code */
const KIT_LINK_LABELS: StockItemLinkSectionLabels = {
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
    ...stockMemberColumns<StockItemKitMember>(),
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
      fromSide,
    ),
  ]);

const accessoriesTable = kitMemberTable("parent");
const parentsTable = kitMemberTable("accessory");

/** The kit sections rendered on one stock item's Edit tab. */
export const StockItemKitPanel = ({
  accessories,
  attachableChoices,
  item,
  kitRollup,
  parents,
}: {
  accessories: readonly StockItemKitMember[];
  attachableChoices: readonly StockItemChoice[];
  item: Pick<StockItem, "id" | "status">;
  kitRollup: KitRollup;
  parents: readonly StockItemKitMember[];
}): JSX.Element => (
  <>
    <KitSummaryPanel kitRollup={kitRollup} />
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
      formatChoice={formatStockItemChoice}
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
