/** Stock pool list, Overview, Edit, New, and Delete templates. */

import type {
  StockPool,
  StockPoolItemMember,
  StockPoolListingMember,
  StockPoolListRow,
  StockPoolOverview,
} from "#db/stock/pools.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { adminPath } from "#shared/admin-surface.ts";
import type { SubmittedValueProps } from "#shared/form-data.ts";
import { entityToFieldValues } from "#shared/forms/values.ts";
import { stockPoolRecord } from "#shared/records/stock-pools.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { recordEditPanel } from "#templates/admin/admin-page.tsx";
import { recordDeletePage, recordName } from "#templates/admin/delete-page.tsx";
import { guidedFormPages } from "#templates/admin/resource-pages.tsx";
import {
  LinkedListingsSection,
  linkedListingsLinkTable,
  POOL_HEALTH_COLUMNS,
  poolListingDetachAction,
} from "#templates/admin/stock/item-listings.tsx";
import {
  stockItemSummaryColumns,
  TablePanel,
} from "#templates/admin/stock/link-section.tsx";
import {
  StockRecordSheet,
  stockNameColumn,
} from "#templates/admin/stock/shared.tsx";
import { propertyColumns } from "#templates/components/translated-table-column.ts";
import { fieldsForm } from "#templates/fields/record-fields.ts";

export const getStockPoolForm = fieldsForm(STOCK_SYSTEM.fields.pool);

export const stockPoolDeletePage = recordDeletePage<StockPool>(
  "stockPoolDelete",
  { name: recordName },
);

const poolColumns = (): TableColumn<StockPoolListRow>[] => [
  stockNameColumn("stockPool"),
  ...propertyColumns([
    ["stock.pool.members", "memberCount"],
    ...POOL_HEALTH_COLUMNS,
  ]),
];

const poolMemberTable = defineTable<StockPoolItemMember>(
  stockItemSummaryColumns,
);

const poolListingsTable = linkedListingsLinkTable<StockPoolListingMember>(
  poolListingDetachAction,
);

export const StockPoolEditPanel = ({
  error,
  pool,
  values,
}: {
  pool: StockPool;
} & SubmittedValueProps): JSX.Element => {
  const form = getStockPoolForm();
  return recordEditPanel("stockPoolEdit", t("common.save_changes"), {
    legend: pool.name,
  })(
    pool.id,
    error,
    <Raw
      html={form.render(values ?? entityToFieldValues(pool, form.fields, {}))}
    />,
  );
};

export const StockPoolOverviewPanel = (
  pool: StockPool,
  overview: StockPoolOverview,
): JSX.Element => (
  <StockRecordSheet
    name={pool.name}
    stats={[
      { label: t("stock.pool.usable"), value: overview.usableCount },
      {
        label: t("stock.pool.out_of_service"),
        value: overview.outOfServiceCount,
      },
      { label: t("stock.pool.members"), value: overview.members.length },
    ]}
  >
    <TablePanel
      emptyKey="stock.pool.members_none"
      rows={overview.members}
      table={poolMemberTable}
      titleKey="stock.pool.members_heading"
    />
    <LinkedListingsSection
      attachAction={adminPath("stockPoolListingAttach", { id: pool.id })}
      attachableListings={overview.attachableListings}
      rows={overview.linkedListings}
      table={poolListingsTable()}
    />
  </StockRecordSheet>
);

export const getStockPoolPages = guidedFormPages(
  stockPoolRecord,
  getStockPoolForm,
  poolColumns,
  {
    intro: "stock.pool.intro",
    none: "stock.pool.none",
  },
);
