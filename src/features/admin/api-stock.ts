/**
 * Admin JSON API routes for stock locations — accessible via API key or
 * cookie+CSRF. The audience and the writes come from the stock location
 * record. The body reads come from the stock location fields.
 */

import type { StockLocation, StockLocationInput } from "#db/stock/locations.ts";
import { stockLocationRecord } from "#shared/records/stock-locations.ts";
import { readOpenBody } from "#shared/rest/field-reads.ts";
import { recordApi } from "#shared/rest/record-api.ts";
import { okResult, type Result } from "#shared/result.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

/** The input of one write: the fields of the body, and the revision that
 *  the caller read. */
const inputOf = (
  body: Record<string, unknown>,
  stored: StockLocation | null,
  expectedRevision: number | null,
): Result<StockLocationInput> => {
  const read = readOpenBody(STOCK_SYSTEM.fields.location, body, stored);
  return read.ok ? okResult({ ...read.value, expectedRevision }) : read;
};

export const stockLocationApiRoutes = recordApi(stockLocationRecord, {
  stripKeys: ["path_index"],
  toCreateInput: (body) => inputOf(body, null, null),
  toUpdateInput: (body, stored) =>
    // An update that names no revision is stale.
    inputOf(body, stored, body.revision ?? null),
});
