/** Only the owner can delete an unused pool. */

import { poolInUse, stockPoolOverviewPart } from "#db/stock/pools.ts";
import { panelPart } from "#features/admin/entity-pages.ts";
import { recordPanelPage } from "#features/admin/record-edit-page.ts";
import {
  defineAdminRoutes,
  destinationRoutes,
  recordRoutes,
} from "#features/admin/route-tables.ts";
import { featureRoutes } from "#features/route-gates.ts";
import { t } from "#i18n";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { formInput } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { pageRenders } from "#templates/admin/resource-pages.tsx";
import { poolListingForms } from "./link-actions.ts";
import { stockPoolRecord } from "./pools-record.ts";
import {
  getStockPoolForm,
  getStockPoolPages,
  StockPoolEditPanel,
  StockPoolOverviewPanel,
  stockPoolDeletePage,
} from "./pools-templates.tsx";

const stockPoolPage = recordPanelPage(stockPoolRecord, StockPoolEditPanel, {
  overview: panelPart(
    (id) => stockPoolOverviewPart(id, !isReadOnly()),
    (overview, pool) => StockPoolOverviewPanel(pool, overview),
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
