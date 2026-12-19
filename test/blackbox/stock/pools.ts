import { stockPoolApi } from "#shared/admin-api-stock.ts";
import { type Api, expectJson } from "#test/blackbox/api.ts";

export const POOLS_LIST = "/admin/stock/pools";
export const POOLS_PATH = "/api/admin/stock-pools";

export const addPool = async (api: Api, name: string) =>
  expectJson(
    await api.post(POOLS_PATH, { name }),
    201,
    stockPoolApi.singleSchema,
  ).pool;
