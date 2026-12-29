import { stockPoolApi } from "#features/stock/api-schema.ts";
import { type Api, expectJson } from "#test/blackbox/api.ts";
import {
  addBulkItem,
  addItem,
  itemBody,
  stockRoom,
} from "#test/blackbox/stock/items.ts";

export const POOLS_LIST = "/admin/stock/pools";
export const POOLS_PATH = "/api/admin/stock-pools";

export const addPool = async (api: Api, name: string) =>
  expectJson(
    await api.post(POOLS_PATH, { name }),
    201,
    stockPoolApi.singleSchema,
  ).pool;

export const tentInPool = async () => {
  const room = await stockRoom();
  const pool = await addPool(room.api, "Shelters");
  const tent = await addItem(room.api, itemBody(room, { pool_id: pool.id }));
  const pegs = await addBulkItem(room, { name: "Pegs", sku: "PEG" });
  return { pegs, pool, room, tent };
};

export const linkPoolListing = (
  api: Api,
  poolId: number,
  listingId: number,
  quantityRequired = 1,
) =>
  api.post(`${POOLS_PATH}/${poolId}/listings`, {
    listing_id: listingId,
    quantity_required: quantityRequired,
  });
