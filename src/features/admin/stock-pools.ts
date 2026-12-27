/** Only the owner can delete an unused pool. */

import { poolInUse, stockPoolOverviewData } from "#db/stock/pools.ts";
import { recordPanelPage } from "#features/admin/record-edit-page.ts";
import {
  defineAdminRoutes,
  destinationRoutes,
  recordRoutes,
} from "#features/admin/route-tables.ts";
import { featureRoutes } from "#features/route-gates.ts";
import { t } from "#i18n";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { stockPoolRecord } from "#shared/records/stock-pools.ts";
import { formInput } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { pageRenders } from "#templates/admin/resource-pages.tsx";
import {
  getStockPoolForm,
  getStockPoolPages,
  StockPoolEditPanel,
  StockPoolOverviewPanel,
  stockPoolDeletePage,
} from "#templates/admin/stock/pools.tsx";
import { poolListingForms } from "./stock-link-actions.ts";

const stockPoolPage = recordPanelPage(stockPoolRecord, StockPoolEditPanel, {
  overview: async (pool) =>
    StockPoolOverviewPanel(
      pool,
      await stockPoolOverviewData(pool.id, !isReadOnly()),
    ),
});

const pages = recordPages(stockPoolRecord, {
  deleteInput: (form) => form.getRaw("confirmIdentifier"),
  form: getStockPoolForm(),
  renderDelete: async (pool, session, error) => {
    const blocked = await poolInUse(pool.id);
    return stockPoolDeletePage(
      pool,
      session,
      blocked ? t("stock.pool.error.pool_in_use") : error,
      blocked,
    );
  },
  renderEditError: stockPoolPage.renderEditError,
  ...pageRenders(getStockPoolPages),
  toInput: formInput(STOCK_SYSTEM.fields.pool),
});

const stockPoolRoutes = defineAdminRoutes({
  ...recordRoutes(stockPoolRecord, pages, stockPoolPage),
  ...destinationRoutes({
    stockPoolListingAttach: { post: poolListingForms.attach },
    stockPoolListingDetach: { post: poolListingForms.detach },
  }),
});

export const adminHandlers = featureRoutes("warehouse", stockPoolRoutes);
