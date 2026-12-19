/** Stock pool pages and pool-to-listing link commands. */

import { tables } from "#db/select/tables.ts";
import {
  hasPoolMembers,
  poolListingLinks,
  stockPoolOverviewData,
} from "#db/stock/pools.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { t } from "#i18n";
import { recordPanelPage } from "#routes/admin/record-edit-page.ts";
import {
  defineAdminRoutes,
  destinationRoutes,
  recordRoutes,
} from "#routes/admin/route-tables.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import {
  stockPoolListingRefusals,
  stockPoolRecord,
} from "#shared/records/stock-pools.ts";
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
import { parentListingLinkHandlers } from "./link-actions.ts";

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
    const blocked = await hasPoolMembers(pool.id);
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

const listingHandlers = parentListingLinkHandlers("pool", {
  exists: stockRowExistsPrimary(tables.stock_pools),
  links: poolListingLinks,
  refusals: stockPoolListingRefusals,
});

export const adminHandlers = defineAdminRoutes({
  ...recordRoutes(stockPoolRecord, pages, stockPoolPage),
  ...destinationRoutes({
    stockPoolListingAttach: { post: listingHandlers.attach },
    stockPoolListingDetach: { post: listingHandlers.detach },
  }),
});
