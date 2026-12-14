/**
 * Admin JSON API routes for stock pools (`/api/admin/stock-pools`) and
 * pool-to-listing links (`/api/admin/stock-pools/:poolId/listings`).
 */

import { tables } from "#db/select/tables.ts";
import { getAllStockPools, poolListingLinks } from "#db/stock/pools.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { stockPoolApi } from "#shared/admin-api-stock-allocations.ts";
import {
  stockPoolListingRefusals,
  stockPoolRecord,
} from "#shared/records/stock-pools.ts";
import { bodyMappers } from "#shared/rest/field-reads.ts";
import { recordApi, recordJsonPolicy } from "#shared/rest/record-api.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { stockParentLinkApi, wireStockLink } from "./api-stock-links.ts";

const poolLinks = stockParentLinkApi({
  exists: stockRowExistsPrimary(tables.stock_pools),
  idParam: "poolId",
  label: stockPoolRecord.api.label,
  policy: recordJsonPolicy(stockPoolRecord.list),
});

/** Admin JSON API routes for `/api/admin/stock-pools*`. */
export const stockPoolApiRoutes = recordApi(
  {
    ...stockPoolRecord,
    getAll: getAllStockPools,
  },
  {
    ...bodyMappers(STOCK_SYSTEM.fields.pool),
    childHandlers: {
      listings: poolLinks.listingChildHandlers(
        stockPoolApi.children.listings,
        poolListingLinks,
        stockPoolListingRefusals,
      ),
    },
    customHandlers: {
      listings: poolLinks.listRoute(
        stockPoolApi.custom.listings.responseSchema,
        poolListingLinks.getLinks,
        (listings) => ({ listings: listings.map(wireStockLink) }),
      ),
    },
    stripKeys: ["name_index"],
  },
);
