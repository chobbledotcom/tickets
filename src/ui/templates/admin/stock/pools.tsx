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
import {
  guidedFormPages,
  recordLinkColumn,
} from "#templates/admin/resource-pages.tsx";
import {
  LinkedListingsSection,
  linkedListingsLinkTable,
  poolListingDetachAction,
} from "#templates/admin/stock/item-listings.tsx";
import {
  stockItemSummaryColumns,
  TableOrEmpty,
} from "#templates/admin/stock/link-section.tsx";
import { StockRecordSheet } from "#templates/admin/stock/shared.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { propertyColumns } from "#templates/components/translated-table-column.ts";
import { fieldsForm } from "#templates/fields/record-fields.ts";

export const getStockPoolForm = fieldsForm(STOCK_SYSTEM.fields.pool);

export const stockPoolDeletePage = recordDeletePage<StockPool>(
  "stockPoolDelete",
  { name: recordName },
);

const POOL_COUNT_COLUMNS: readonly (readonly [
  string,
  "memberCount" | "outOfServiceCount" | "usableCount",
])[] = [
  ["stock.pool.members", "memberCount"],
  ["stock.pool.usable", "usableCount"],
  ["stock.pool.out_of_service", "outOfServiceCount"],
];

const poolColumns = (): TableColumn<StockPoolListRow>[] => [
  recordLinkColumn(
    "common.name",
    "stockPool",
    (pool) => pool.id,
    (pool) => pool.name,
  ),
  ...propertyColumns<
    StockPoolListRow,
    "memberCount" | "outOfServiceCount" | "usableCount"
  >(POOL_COUNT_COLUMNS),
];

const poolMemberTable = defineTable<StockPoolItemMember>(
  stockItemSummaryColumns<StockPoolItemMember>(),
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
} & SubmittedValueProps): JSX.Element =>
  recordEditPanel("stockPoolEdit", t("common.save_changes"), {
    legend: pool.name,
  })(
    pool.id,
    error,
    <Raw
      html={getStockPoolForm().render(
        values ?? entityToFieldValues(pool, getStockPoolForm().fields, {}),
      )}
    />,
  );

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
    <Panel
      flush={overview.members.length > 0}
      title={t("stock.pool.members_heading")}
    >
      <TableOrEmpty
        emptyKey="stock.pool.members_none"
        rows={overview.members}
        table={poolMemberTable}
      />
    </Panel>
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
