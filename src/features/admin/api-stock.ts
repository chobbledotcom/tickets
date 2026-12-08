/**
 * Admin JSON API routes for stock locations and stock items — accessible via
 * API key or cookie+CSRF. The audience and the writes come from each record.
 * The body reads come from the fields of each record.
 */

import type * as v from "valibot";
import type { TxScope } from "#db/client.ts";
import {
  getAllStockItems,
  readStockItemOn,
  stockItemWrites,
  transitionStockItem,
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
import type { RecordActor } from "#shared/rest/record-contract.ts";
import { apiFailureResponse } from "#shared/rest/record-failure.ts";
import type { RecordSurface } from "#shared/rest/record-surface.ts";
import { okResult, type Result } from "#shared/result.ts";
import {
  STOCK_ITEM_MACHINE,
  STOCK_LOCATION_MACHINE,
} from "#shared/stock/machines.ts";
import {
  STOCK_ITEM_ACTIVITY_NAME,
  STOCK_LOCATION_ACTIVITY_NAME,
} from "#shared/stock/primitives.ts";
import type { StatusMove } from "#shared/stock/status-machine.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

const LOCATION_PRIVATE_FIELDS = ["path_index"] as const;
const ITEM_PRIVATE_FIELDS = ["sku_index"] as const;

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

/** The route that moves one row to the status that the event of the body
 *  names. `param` names the id of the row in the route. */
const transitionRoute =
  <Row extends { readonly id: number }, Command, Failure extends string>(
    record: RecordSurface & {
      readonly api: { readonly label: string };
      readonly load: (id: number, actor: RecordActor) => Promise<Row | null>;
    },
    param: string,
    spec: {
      move: StatusMove<Command, Row, Failure>;
      refusals: RefusalWords<NoInfer<Failure>>;
      schema: v.GenericSchema<unknown, Command>;
      stripKeys: readonly string[];
    },
  ): RouteHandlerFn =>
  (request, params) =>
    withApiEntity(
      request,
      (id, session): Promise<Row | null> => record.load(id, { session }),
      params[param] as number,
      record.api.label,
      async (row, _session, body) => {
        const parsed = parseApiBody(spec.schema, body);
        if (!parsed.ok) return apiErrorResponse(parsed.error);
        const moved = await spec.move(row.id, parsed.value);
        return moved.ok
          ? jsonResponse({
              [record.api.label.toLowerCase()]: recordWireRow(
                moved.value,
                spec.stripKeys,
              ),
            })
          : apiFailureResponse(
              record.api.label,
              refusalVerdict(spec.refusals, moved.error),
            );
      },
      recordJsonPolicy(record),
    );

/** The options of the JSON API of one stock record: the status route, the
 *  keys that an answer leaves out, and the body reads. `param` names the id
 *  of the row in the status route. */
const stockApiOptions = <
  const Fields extends readonly OpenField[],
  Row extends { readonly id: number; name: string },
  Failure extends string,
  Command,
  const Keys extends readonly string[],
>(
  record: Parameters<typeof transitionRoute<Row, Command, Failure>>[0],
  param: string,
  stripKeys: Keys,
  fields: Fields,
  load: Parameters<typeof revisionMappers<Fields, Row, Failure>>[1],
  update: Parameters<typeof revisionMappers<Fields, Row, Failure>>[2],
  move: StatusMove<Command, Row, Failure>,
  schema: v.GenericSchema<unknown, Command>,
  refusals: RefusalWords<NoInfer<Failure>>,
  activityName: string,
) => ({
  customHandlers: {
    transition: transitionRoute(record, param, {
      move,
      refusals,
      schema,
      stripKeys,
    }),
  },
  stripKeys,
  ...revisionMappers(fields, load, update, refusals, activityName),
});

export const stockLocationApiRoutes = recordApi(
  stockLocationRecord,
  stockApiOptions(
    stockLocationRecord,
    "locationId",
    LOCATION_PRIVATE_FIELDS,
    STOCK_SYSTEM.fields.location,
    readStockLocationOn,
    stockLocationWrites.updateFrom,
    transitionStockLocation,
    STOCK_LOCATION_MACHINE.TransitionSchema,
    stockLocationRefusals,
    STOCK_LOCATION_ACTIVITY_NAME,
  ),
);

export const stockItemApiRoutes = recordApi(
  { ...stockItemRecord, getAll: getAllStockItems },
  stockApiOptions(
    stockItemRecord,
    "itemId",
    ITEM_PRIVATE_FIELDS,
    STOCK_SYSTEM.fields.item,
    readStockItemOn,
    stockItemWrites.updateFrom,
    transitionStockItem,
    STOCK_ITEM_MACHINE.TransitionSchema,
    stockItemRefusals,
    STOCK_ITEM_ACTIVITY_NAME,
  ),
);
