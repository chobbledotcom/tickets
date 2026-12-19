// effects: pure
/** Kit readiness, accessories, and parent items on a stock item Overview. */

import type { StockItemOverview } from "#db/stock/item-reads.ts";
import type { StockItemKitMember } from "#db/stock/kit-members.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import { stockItemLabel } from "#shared/stock/format.ts";
import {
  detachLinkColumn,
  LinkSection,
  type LinkSectionLabels,
  stockLinkTable,
  stockMemberColumns,
  TablePanel,
} from "#templates/admin/stock/link-section.tsx";
import { KitSummaryPanel } from "#templates/admin/stock/metrics.tsx";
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

const KIT_FLAGS = [
  ["requiredInKit", "stock.kit.required_in_kit"],
  ["packedInsideParent", "stock.kit.packed_inside"],
] as const;
/* jscpd:ignore-end */

const kitMemberTable = (fromSide: "accessory" | "parent") =>
  stockLinkTable<StockItemKitMember>(
    [
      ...stockMemberColumns,
      ...KIT_FLAGS.map(([key, labelKey]) =>
        translatedTableColumn(labelKey, (row: StockItemKitMember) =>
          yesNoText(row[key]),
        ),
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

const kitFlagFields = (): JSX.Element => (
  <>
    {KIT_FLAGS.map(([name, labelKey]) => (
      <label>
        <input name={name} type="checkbox" value="true" />
        {t(labelKey)}
      </label>
    ))}
  </>
);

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
      extraFields={kitFlagFields()}
      formatChoice={stockItemLabel}
      labels={KIT_LINK_LABELS}
      rows={accessories}
      table={accessoriesTable()}
    >
      <KitSummaryPanel kitRollup={kitRollup} />
    </LinkSection>
    {parents.length === 0 ? null : (
      <TablePanel
        rows={parents}
        table={parentsTable()}
        titleKey="stock.kit.parents_heading"
      />
    )}
  </>
);
