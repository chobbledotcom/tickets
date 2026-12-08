/**
 * Admin JSON API routes for stock locations and stock items — accessible via
 * API key or cookie+CSRF. The audience and the writes come from each record.
 * The body reads come from the fields of each record.
 */

import { transitionStockLocation } from "#db/stock/locations.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { stockItemRecord } from "#shared/records/stock-items.ts";
import {
  stockLocationRecord,
  stockLocationRefusals,
} from "#shared/records/stock-locations.ts";
import { parseApiBody, withApiEntity } from "#shared/rest/crud-parsers.ts";
import { type OpenField, readOpenBody } from "#shared/rest/field-reads.ts";
import {
  recordApi,
  recordJsonPolicy,
  recordWireRow,
} from "#shared/rest/record-api.ts";
import { refusalVerdict } from "#shared/rest/record-command.ts";
import { apiFailureResponse } from "#shared/rest/record-failure.ts";
import { okResult } from "#shared/result.ts";
import { StockLocationTransitionSchema } from "#shared/stock/commands.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

const LOCATION_LABEL = ADMIN_API_RESOURCES["stock-locations"].label;
const PRIVATE_FIELDS = ["path_index"] as const;

/** The create and update reads of a record whose update names the revision
 *  that its caller read. An update that names no revision is stale. */
const revisionMappers = <const Fields extends readonly OpenField[]>(
  fields: Fields,
) => {
  const inputOf = (
    body: Record<string, unknown>,
    stored: object | null,
    expectedRevision: number | null,
  ) => {
    const read = readOpenBody(fields, body, stored);
    return read.ok ? okResult({ ...read.value, expectedRevision }) : read;
  };
  return {
    toCreateInput: (body: Record<string, unknown>) => inputOf(body, null, null),
    toUpdateInput: (
      body: Record<string, unknown> & { revision?: number | undefined },
      stored: object,
    ) => inputOf(body, stored, body.revision ?? null),
  };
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
      return moved.ok
        ? jsonResponse({
            location: recordWireRow(moved.value, PRIVATE_FIELDS),
          })
        : apiFailureResponse(
            LOCATION_LABEL,
            refusalVerdict(stockLocationRefusals, moved.error),
          );
    },
    recordJsonPolicy(stockLocationRecord),
  );

export const stockLocationApiRoutes = recordApi(stockLocationRecord, {
  customHandlers: { transition: handleTransition },
  stripKeys: PRIVATE_FIELDS,
  ...revisionMappers(STOCK_SYSTEM.fields.location),
});

export const stockItemApiRoutes = recordApi(stockItemRecord, {
  stripKeys: ["sku_index"],
  ...revisionMappers(STOCK_SYSTEM.fields.item),
});
