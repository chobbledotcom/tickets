// effects: pure
/** Staff can create a hold or release one specific revision of it. */
import * as v from "valibot";
import {
  CreateStockHoldBodySchema,
  ReleaseStockHoldBodySchema,
  StockHoldConflictSchema,
  StockHoldRowSchema,
} from "#shared/stock/hold-wire.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { serializeWire } from "#shared/stock/wire.ts";

const holdResponse = v.object({ hold: StockHoldRowSchema });
const createResponse = v.object({
  ...holdResponse.entries,
  replayed: v.boolean(),
});

export const stockHoldApi = {
  createBodySchema: CreateStockHoldBodySchema,
  createConflictSchema: StockHoldConflictSchema,
  createResponseSchema: createResponse,
  custom: {
    release: {
      bodySchema: ReleaseStockHoldBodySchema,
      conflictSchema: StockHoldConflictSchema,
      method: "POST",
      responseSchema: holdResponse,
      subpath: ":holdId/release",
    },
  },
  feature: STOCK_SYSTEM.feature,
  label: "Hold",
  path: "stock-holds",
  serves: { create: true },
  singleSchema: createResponse,
} as const;

export const wireStockHoldCreate = serializeWire(
  stockHoldApi.createResponseSchema,
);
export const wireStockHoldRelease = serializeWire(holdResponse);
export const wireStockHoldConflict = serializeWire(StockHoldConflictSchema);
