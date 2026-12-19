/** Stock pool list, Overview and forms. */

import type {
  StockPool,
  StockPoolListRow,
  StockPoolOverview,
  StockPoolTotals,
} from "#db/stock/pools.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import type { SubmittedValueProps } from "#shared/form-data.ts";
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
import { stockItemSummaryColumns } from "#templates/admin/stock/link-section.tsx";
import { StockRecordSheet } from "#templates/admin/stock/shared.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import { fieldsForm } from "#templates/fields/record-fields.ts";

export const getStockPoolForm = fieldsForm(STOCK_SYSTEM.fields.pool);

export const stockPoolDeletePage = recordDeletePage<StockPool>(
  "stockPoolDelete",
  { name: recordName },
);

const totals = [
  ["stock.pool.members", (row: StockPoolTotals) => row.memberCount],
  ["stock.pool.usable", (row: StockPoolTotals) => row.usableCount],
  [
    "stock.pool.out_of_service",
    (row: StockPoolTotals) => row.outOfServiceCount,
  ],
] as const;

const poolColumns = (): TableColumn<StockPoolListRow>[] => [
  recordLinkColumn(
    "common.name",
    "stockPool",
    (row: StockPoolListRow) => row.id,
    (row) => row.name,
  ),
  ...totals.map(([label, count]) => translatedTableColumn(label, count)),
];

export const getStockPoolPages = guidedFormPages(
  stockPoolRecord,
  getStockPoolForm,
  poolColumns,
  { intro: "stock.pool.intro", none: "stock.pool.none" },
);

export const StockPoolEditPanel = (
  pool: StockPool,
  { error, values }: SubmittedValueProps,
): JSX.Element =>
  recordEditPanel("stockPoolEdit", t("common.save_changes"), {
    legend: pool.name,
  })(
    pool.id,
    error,
    <Raw html={getStockPoolForm().render(values ?? { name: pool.name })} />,
  );

const memberTable = defineTable(stockItemSummaryColumns);

export const StockPoolOverviewPanel = (
  pool: StockPool,
  { members, ...counts }: StockPoolOverview,
): JSX.Element => {
  const supply = { ...counts, memberCount: members.length };
  return (
    <StockRecordSheet
      facts={totals.map(([label, count]) => ({
        label: t(label),
        value: count(supply),
      }))}
      name={pool.name}
    >
      <Panel title={t("stock.pool.members_heading")}>
        {members.length === 0 ? (
          <p>{t("stock.pool.members_none")}</p>
        ) : (
          renderTable(memberTable, members)
        )}
      </Panel>
    </StockRecordSheet>
  );
};
