/**
 * Admin JSON API routes for stock locations — accessible via API key or
 * cookie+CSRF. The audience and the writes come from the stock location
 * record. The body reads come from the stock location fields.
 */

import {
  getStockLocation,
  type StockLocation,
  type StockLocationInput,
  transitionStockLocation,
} from "#db/stock/locations.ts";
import { t } from "#i18n";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import { StockLocationTransitionBodySchema } from "#shared/admin-api-stock.ts";
import { snakeCaseKeys } from "#shared/column-names.ts";
import { withoutKey } from "#shared/fp-records.ts";
import { stockLocationRecord } from "#shared/records/stock-locations.ts";
import { parseApiBody, withApiEntity } from "#shared/rest/crud-parsers.ts";
import { readOpenBody } from "#shared/rest/field-reads.ts";
import { recordApi, recordJsonPolicy } from "#shared/rest/record-api.ts";
import { okResult, type Result } from "#shared/result.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

const FIELDS = STOCK_SYSTEM.fields.location;

/** The row as the API sends it. The blind index stays on the server. */
const toApiLocation = (location: StockLocation) =>
  withoutKey("path_index")(snakeCaseKeys(location));

/** The input of one write: the fields of the body, and the revision that
 *  the caller read. */
const inputOf = (
  body: Record<string, unknown>,
  stored: StockLocation | null,
  expectedRevision: number | null,
): Result<StockLocationInput> => {
  const read = readOpenBody(FIELDS, body, stored);
  return read.ok ? okResult({ ...read.value, expectedRevision }) : read;
};

/** Move one location to the status that the body's event names. */
const handleTransition: RouteHandlerFn = (request, { locationId }) =>
  withApiEntity(
    request,
    getStockLocation,
    locationId as number,
    "Location",
    async (location, _session, body) => {
      const parsed = parseApiBody(StockLocationTransitionBodySchema, body);
      if (!parsed.ok) return apiErrorResponse(parsed.error);
      const moved = await transitionStockLocation(
        location.id,
        parsed.value.event,
        parsed.value.revision,
      );
      if (moved.ok)
        return jsonResponse({ location: toApiLocation(moved.value) });
      if (moved.error === "not-found") {
        return apiErrorResponse("Location not found", 404);
      }
      return apiErrorResponse(
        t(`stock.location.error.${moved.error}`),
        moved.error === "stale" ? 409 : 400,
      );
    },
    recordJsonPolicy(stockLocationRecord),
  );

export const stockLocationApiRoutes = recordApi(stockLocationRecord, {
  customHandlers: { transition: handleTransition },
  stripKeys: ["path_index"],
  toCreateInput: (body) => inputOf(body, null, null),
  toUpdateInput: (body, stored) =>
    // An update that names no revision is stale.
    inputOf(body, stored, body.revision ?? null),
});
