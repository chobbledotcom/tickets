/** Stock pool pages and pool-to-listing link commands. */

import {
  poolListingLinks,
  type StockPool,
  stockPoolOverviewData,
} from "#db/stock/pools.ts";
import {
  defineAdminRoutes,
  destinationRoutes,
  recordRoutes,
} from "#routes/admin/route-tables.ts";
import { createEntityHandler, createIdEntityHandler } from "#routes/entity.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import {
  stockPoolListingRefusals,
  stockPoolRecord,
} from "#shared/records/stock-pools.ts";
import { formInput } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { readLinkTargetForm } from "#shared/stock/item-listings.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import {
  getStockPoolForm,
  getStockPoolPages,
  StockPoolEditPanel,
  StockPoolOverviewPanel,
  stockPoolDeletePage,
} from "#templates/admin/stock/pools.tsx";
import { submittedValueProps } from "./entity-write-tab.ts";
import { recordEditPage } from "./record-edit-page.ts";
import {
  itemLinkActionResponse,
  runLinkAttachForm,
} from "./stock-link-actions.ts";

const stockPoolPage = recordEditPage(stockPoolRecord, {
  edit: (pool, _ctx, rejected) =>
    Promise.resolve(
      StockPoolEditPanel({ pool, ...submittedValueProps(rejected) }),
    ),
  overview: async (pool) =>
    StockPoolOverviewPanel(
      pool,
      await stockPoolOverviewData(pool.id, !isReadOnly()),
    ),
});

const pages = recordPages(stockPoolRecord, {
  form: getStockPoolForm(),
  renderDelete: stockPoolDeletePage,
  renderEditError: stockPoolPage.renderEditError,
  renderList: (...args) => getStockPoolPages().listPage(...args),
  renderNew: (...args) => getStockPoolPages().newPage(...args),
  toInput: formInput(STOCK_SYSTEM.fields.pool),
});

const readListingLinkForm = readLinkTargetForm("listingId", "listing_missing");

const handlePoolListingAttach = createIdEntityHandler(stockPoolRecord.load)(
  formGuardAt("stockPoolListingAttach"),
)((pool, _session, form) =>
  runLinkAttachForm({
    attach: ({ id, quantityRequired }) =>
      poolListingLinks.attach(pool.id, id, quantityRequired),
    form,
    read: readListingLinkForm,
    refusals: stockPoolListingRefusals,
    returnPath: adminPath("stockPool", { id: pool.id }),
    successKey: "stock.pool.success.listing_attached",
  }),
);

const handlePoolListingDetach = createEntityHandler<
  { id: number; listingId: number },
  StockPool
>(({ id }) => stockPoolRecord.load(id))(formGuardAt("stockPoolListingDetach"))(
  async (pool, _session, form, _request, params) =>
    itemLinkActionResponse(
      stockPoolListingRefusals,
      form.getString("from") === "listing"
        ? adminPath("listingStock", { id: params.listingId })
        : adminPath("stockPool", { id: pool.id }),
      form.getString("from") === "listing"
        ? "stock.listing_stock.pool_detached"
        : "stock.pool.success.listing_detached",
      await poolListingLinks.ops.detach(pool.id, params.listingId),
    ),
);

export const adminHandlers = defineAdminRoutes({
  ...recordRoutes(stockPoolRecord, pages, stockPoolPage),
  ...destinationRoutes({
    stockPoolListingAttach: { post: handlePoolListingAttach },
    stockPoolListingDetach: { post: handlePoolListingDetach },
  }),
});
