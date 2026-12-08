/**
 * Admin JSON API routes for stock locations — accessible via API key or
 * cookie+CSRF. The audience and the writes come from the stock location
 * record. The body reads come from the stock location fields.
 */

import {
  type StockLocation,
  type StockLocationInput,
  transitionStockLocation,
} from "#db/stock/locations.ts";
import { t } from "#i18n";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { stockLocationRecord } from "#shared/records/stock-locations.ts";
import { parseApiBody, withApiEntity } from "#shared/rest/crud-parsers.ts";
import { readOpenBody } from "#shared/rest/field-reads.ts";
import {
  recordApi,
  recordJsonPolicy,
  recordWireRow,
} from "#shared/rest/record-api.ts";
import { okResult, type Result } from "#shared/result.ts";
import {
  StockLocationTransitionSchema,
  stockLocationTransitionRefusal,
} from "#shared/stock/commands.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

const FIELDS = STOCK_SYSTEM.fields.location;
const LOCATION_LABEL = ADMIN_API_RESOURCES["stock-locations"].label;
const PRIVATE_FIELDS = ["path_index"] as const;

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
    (id, session) => stockLocationRecord.load(id, { session }),
    locationId as number,
    LOCATION_LABEL,
    async (location, _session, body) => {
      const parsed = parseApiBody(StockLocationTransitionSchema, body);
      if (!parsed.ok) return apiErrorResponse(parsed.error);
      const moved = await transitionStockLocation(location.id, parsed.value);
      if (moved.ok) {
        return jsonResponse({
          location: recordWireRow(moved.value, PRIVATE_FIELDS),
        });
      }
      if (moved.error === "not-found") {
        return apiErrorResponse(`${LOCATION_LABEL} not found`, 404);
      }
      const refusal = stockLocationTransitionRefusal(moved.error);
      return apiErrorResponse(t(refusal.key), refusal.status);
    },
    recordJsonPolicy(stockLocationRecord),
  );

export const stockLocationApiRoutes = recordApi(stockLocationRecord, {
  customHandlers: { transition: handleTransition },
  stripKeys: PRIVATE_FIELDS,
  toCreateInput: (body) => inputOf(body, null, null),
  toUpdateInput: (body, stored) =>
    // An update that names no revision is stale.
    inputOf(body, stored, body.revision ?? null),
});
