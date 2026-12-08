/**
 * Admin JSON API routes for stock locations and stock items — accessible via
 * API key or cookie+CSRF. The audience and the writes come from each record.
 * The body reads come from the fields of each record.
 */

import type { TxScope } from "#db/client.ts";
import {
  getAllStockItems,
  readStockItemOn,
  stockItemWrites,
} from "#db/stock/items.ts";
import {
  readStockLocationOn,
  stockLocationWrites,
  transitionStockLocation,
} from "#db/stock/locations.ts";
import type { RevisionChecked } from "#db/stock/revision-writes.ts";
import {
  refuseTheWriteOn,
  TransactionValidationError,
} from "#db/transaction-error.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import {
  stockItemRecord,
  stockItemRefusals,
} from "#shared/records/stock-items.ts";
import {
  stockLocationRecord,
  stockLocationRefusals,
} from "#shared/records/stock-locations.ts";
import { parseApiBody, withApiEntity } from "#shared/rest/crud-parsers.ts";
import { fieldsTooLongErrorOrNull } from "#shared/rest/field-caps.ts";
import {
  bodyMappers,
  type OpenField,
  readOpenBody,
} from "#shared/rest/field-reads.ts";
import type { FieldsInput } from "#shared/rest/field-specs.ts";
import { logNameActivity } from "#shared/rest/record.ts";
import {
  recordApi,
  recordJsonPolicy,
  recordWireRow,
} from "#shared/rest/record-api.ts";
import {
  type RefusalWords,
  refusalVerdict,
  writeLogged,
} from "#shared/rest/record-command.ts";
import { apiFailureResponse } from "#shared/rest/record-failure.ts";
import { okResult, type Result } from "#shared/result.ts";
import { StockLocationTransitionSchema } from "#shared/stock/commands.ts";
import {
  STOCK_ITEM_ACTIVITY_NAME,
  STOCK_LOCATION_ACTIVITY_NAME,
} from "#shared/stock/primitives.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

const LOCATION_LABEL = ADMIN_API_RESOURCES["stock-locations"].label;
const PRIVATE_FIELDS = ["path_index"] as const;

/** A sparse change keeps the fields of the row whose revision it names. */
const revisionMappers = <
  const Fields extends readonly OpenField[],
  Row extends { name: string },
  Failure extends string,
>(
  fields: Fields,
  load: (tx: TxScope, id: number) => Promise<Row>,
  update: (
    id: number,
    revision: number | null,
    input: (tx: TxScope) => Promise<FieldsInput<Fields> & RevisionChecked>,
    tx?: TxScope,
  ) => Promise<Result<Row, Failure>>,
  words: RefusalWords<Failure>,
  activityName: string,
) => {
  const { toCreateInput } = bodyMappers(fields);
  const log = logNameActivity(activityName);
  return {
    toCreateInput: (body: Record<string, unknown>) => {
      const read = toCreateInput(body);
      return read.ok
        ? okResult({ ...read.value, expectedRevision: null })
        : read;
    },
    updateFromBody: (
      id: number,
      body: Record<string, unknown> & { revision?: number | undefined },
    ) => {
      const revision = body.revision ?? null;
      const input = async (tx: TxScope) => {
        const read = readOpenBody(fields, body, await load(tx, id));
        if (!read.ok) throw new TransactionValidationError(read.error);
        refuseTheWriteOn(fieldsTooLongErrorOrNull(fields, read.value));
        return { ...read.value, expectedRevision: revision };
      };
      return writeLogged<Row, Failure>({
        log: (row, tx) => log(row.name, "updated", tx),
        words: { ...words, transaction: "shared" },
        write: (tx) => update(id, revision, input, tx),
      });
    },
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
  ...revisionMappers(
    STOCK_SYSTEM.fields.location,
    readStockLocationOn,
    stockLocationWrites.updateFrom,
    stockLocationRefusals,
    STOCK_LOCATION_ACTIVITY_NAME,
  ),
});

export const stockItemApiRoutes = recordApi(
  { ...stockItemRecord, getAll: getAllStockItems },
  {
    stripKeys: ["sku_index"],
    ...revisionMappers(
      STOCK_SYSTEM.fields.item,
      readStockItemOn,
      stockItemWrites.updateFrom,
      stockItemRefusals,
      STOCK_ITEM_ACTIVITY_NAME,
    ),
  },
);
