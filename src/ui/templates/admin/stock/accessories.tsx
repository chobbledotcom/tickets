/**
 * Kit link panels on a stock item Edit tab. Shows accessories in this kit and
 * parent items that use this item.
 */

import type { StockItemKitMember } from "#db/stock/accessories.ts";
import type { StockItem } from "#db/stock/items.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import { STOCK_ITEM_MACHINE } from "#shared/stock/machines.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { recordLinkColumn } from "#templates/admin/resource-pages.tsx";
import { wordColumn } from "#templates/admin/stock/shared.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";

/** One item choice offered by the Attach accessory dropdown. */
export type AttachableKitItem = Pick<StockItem, "id" | "name" | "sku">;

const yesNoText = (flag: boolean): string =>
  flag ? t("common.yes") : t("common.no");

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
    translatedTableColumn("stock.kit.quantity_required", (row) =>
      String(row.quantityRequired),
    ),
    translatedTableColumn("stock.kit.required_in_kit", (row) =>
      yesNoText(row.requiredInKit),
    ),
    translatedTableColumn("stock.kit.packed_inside", (row) =>
      yesNoText(row.packedInsideParent),
    ),
    translatedTableColumn("common.actions", (row) => (
      <AdminPostForm
        action={adminPath("stockItemAccessoryDetach", {
          accessoryId: row.accessoryItemId,
          id: row.parentItemId,
        })}
        layout="inline"
      >
        <input name="from" type="hidden" value={fromSide} />
        <SubmitButton icon="trash-2">{t("stock.kit.detach")}</SubmitButton>
      </AdminPostForm>
    )),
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
    <h2>{t("stock.kit.accessories_heading")}</h2>
    {accessories.length === 0 ? (
      <p>{t("stock.kit.none")}</p>
    ) : (
      renderTable(accessoriesTable, accessories)
    )}
    {STOCK_ITEM_MACHINE.deletable(item) ||
    attachableChoices.length === 0 ? null : (
      <AdminPostForm
        action={adminPath("stockItemAccessoryAttach", { id: item.id })}
        layout="inline"
      >
        <label>
          {t("stock.kit.accessory")}
          <select name="accessoryItemId" required>
            <option value="">{t("stock.kit.choose_accessory")}</option>
            {attachableChoices.map((choice) => (
              <option value={choice.id}>
                {`${choice.sku} — ${choice.name}`}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("stock.kit.quantity_required")}
          <input min="1" name="quantityRequired" type="number" value="1" />
        </label>
        <label>
          <input name="requiredInKit" type="checkbox" value="true" />
          {t("stock.kit.required_in_kit")}
        </label>
        <label>
          <input name="packedInsideParent" type="checkbox" value="true" />
          {t("stock.kit.packed_inside")}
        </label>
        <SubmitButton icon="plus">{t("stock.kit.attach")}</SubmitButton>
      </AdminPostForm>
    )}
    {parents.length === 0 ? null : (
      <>
        <h2>{t("stock.kit.parents_heading")}</h2>
        {renderTable(parentsTable, parents)}
      </>
    )}
  </>
);
