// effects: pure
/** Kit readiness, accessories, and parent items on a stock item Overview. */

import type { StockItemKitMember } from "#db/stock/accessories.ts";
import type { StockItemOverview } from "#db/stock/item-reads.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import {
  detachLinkColumn,
  formatStockItemChoice,
  LinkSection,
  type LinkSectionLabels,
  stockLinkTable,
  stockMemberColumns,
} from "#templates/admin/stock/link-section.tsx";
import { KitSummaryPanel } from "#templates/admin/stock/metrics.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";

const yesNoText = (flag: boolean): string =>
  flag ? t("common.yes") : t("common.no");

/* jscpd:ignore-start -- static data, not code */
const KIT_LINK_LABELS: LinkSectionLabels = {
  attach: "stock.kit.attach",
  choiceFieldName: "accessoryItemId",
  choiceLabel: "stock.kit.accessory",
  choosePrompt: "stock.kit.choose_accessory",
  emptyKey: "stock.kit.none",
  heading: "stock.kit.accessories_heading",
};
/* jscpd:ignore-end */

const kitMemberTable = (fromSide: "accessory" | "parent") =>
  stockLinkTable<StockItemKitMember>(
    [
      ...stockMemberColumns<StockItemKitMember>(),
      translatedTableColumn("stock.kit.required_in_kit", (row) =>
        yesNoText(row.requiredInKit),
      ),
      translatedTableColumn("stock.kit.packed_inside", (row) =>
        yesNoText(row.packedInsideParent),
      ),
    ],
    detachLinkColumn(
      (row) =>
        adminPath("stockItemAccessoryDetach", {
          accessoryId: row.accessoryItemId,
          id: row.parentItemId,
        }),
      fromSide,
    ),
  );

const accessoriesTable = kitMemberTable("parent");
const parentsTable = kitMemberTable("accessory");

/** The kit and each parent that uses this item. */
export const StockItemKitPanel = ({
  accessories,
  attachableChoices,
  itemId,
  kitRollup,
  parents,
}: Pick<
  StockItemOverview,
  "accessories" | "attachableChoices" | "kitRollup" | "parents"
> & {
  itemId: number;
}): JSX.Element => (
  <>
    <LinkSection
      attachAction={adminPath("stockItemAccessoryAttach", { id: itemId })}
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
      labels={KIT_LINK_LABELS}
      rows={accessories}
      table={accessoriesTable()}
    >
      <KitSummaryPanel kitRollup={kitRollup} />
    </LinkSection>
    {parents.length === 0 ? null : (
      <Panel flush title={t("stock.kit.parents_heading")}>
        {renderTable(parentsTable(), parents)}
      </Panel>
    )}
  </>
);
