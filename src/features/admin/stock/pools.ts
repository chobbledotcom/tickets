/** Stock pool pages and pool-to-listing link commands. */

import { tables } from "#db/select/tables.ts";
import { poolListingLinks, stockPoolOverviewData } from "#db/stock/pools.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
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

const stockPoolPage = recordPanelPage(
  stockPoolRecord,
  (pool, submitted) => StockPoolEditPanel({ pool, ...submitted }),
  {
    overview: async (pool) =>
      StockPoolOverviewPanel(
        pool,
        await stockPoolOverviewData(pool.id, !isReadOnly()),
      ),
  },
);

const pages = recordPages(stockPoolRecord, {
  form: getStockPoolForm(),
  renderDelete: stockPoolDeletePage,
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
