/**
 * Admin JSON API routes for stock locations and stock items — accessible via
 * API key or cookie+CSRF. The audience and the writes come from each record.
 * The body reads come from the fields of each record.
 */

import * as v from "valibot";
import type { TxScope } from "#db/client.ts";
import { tables } from "#db/select/tables.ts";
import {
  attachStockItemAccessory,
  detachStockItemAccessoryConfirmed,
  getStockItemKitLinks,
  type StockItemAccessory,
  updateStockItemAccessory,
} from "#db/stock/accessories.ts";
import {
  getAllStockItems,
  readStockItemOn,
  stockItemWrites,
} from "#db/stock/items.ts";
import {
  readStockLocationOn,
  stockLocationWrites,
} from "#db/stock/locations.ts";
import {
  type RevisionChecked,
  stockRowExistsPrimary,
} from "#db/stock/revision-writes.ts";
import {
  refuseTheWriteOn,
  TransactionValidationError,
} from "#db/transaction-error.ts";
import { identifierMismatchMessage } from "#routes/admin/confirmation.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { withAuth } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import {
  adminApiIdParam,
  DeleteBodySchema,
} from "#shared/admin-api-resources.ts";
import { stockItemApi } from "#shared/admin-api-stock.ts";
import {
  stockItemAccessoryRefusals,
  stockItemRecord,
  stockItemStatus,
} from "#shared/records/stock-items.ts";
import {
  stockLocationRecord,
  stockLocationStatus,
} from "#shared/records/stock-locations.ts";
import { parseApiBody } from "#shared/rest/crud-parsers.ts";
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
import type { RecordSurface } from "#shared/rest/record-surface.ts";
import { okResult, type Result } from "#shared/result.ts";
import {
  kitOptionsFromWire,
  type StockAccessoryFailure,
} from "#shared/stock/accessories.ts";
import type { StatusMove } from "#shared/stock/status-machine.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

/** One revision-checked sparse update on an open transaction. */
type RevisionUpdater<
  Fields extends readonly OpenField[],
  Row,
  Failure extends string,
> = (
  id: number,
  revision: number | null,
  input: (tx: TxScope) => Promise<FieldsInput<Fields> & RevisionChecked>,
  tx?: TxScope,
) => Promise<Result<Row, Failure>>;

/** A sparse change keeps the fields of the row whose revision it names. */
const revisionMappers = <
  const Fields extends readonly OpenField[],
  Row extends { name: string },
  Failure extends string,
>(spec: {
  activityName: string;
  fields: Fields;
  load: (tx: TxScope, id: number) => Promise<Row>;
  update: RevisionUpdater<Fields, Row, Failure>;
  words: RefusalWords<Failure>;
}) => {
  const { toCreateInput } = bodyMappers(spec.fields);
  const log = logNameActivity(spec.activityName);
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
        const read = readOpenBody(spec.fields, body, await spec.load(tx, id));
        if (!read.ok) throw new TransactionValidationError(read.error);
        refuseTheWriteOn(fieldsTooLongErrorOrNull(spec.fields, read.value));
        return { ...read.value, expectedRevision: revision };
      };
      return writeLogged<Row, Failure>({
        log: (row, tx) => log(row.name, "updated", tx),
        words: { ...spec.words, transaction: "shared" },
        write: (tx) => spec.update(id, revision, input, tx),
      });
    },
  };
};

/** The route that moves one row to the status that the event of the body
 *  names. The write reads the row on the primary inside its transaction, so
 *  a replica behind the primary does not answer 404. A refused body still
 *  answers 404 when no row holds the id on the primary. */
const transitionRoute = <
  Row extends { readonly id: number },
  Schema extends v.GenericSchema,
  Failure extends string,
>(
  record: RecordSurface & { readonly api: { readonly label: string } },
  spec: {
    exists: (id: number) => Promise<boolean>;
    move: StatusMove<v.InferOutput<Schema>, Row, Failure>;
    refusals: RefusalWords<NoInfer<Failure>>;
    schema: Schema;
    stripKeys: readonly string[];
  },
): RouteHandlerFn => {
  const param = adminApiIdParam(record.api.label);
  const policy = recordJsonPolicy(record.list);
  const responseKey = record.api.label.toLowerCase();
  return (request, params) =>
    withAuth(request, policy, async (_session, body) => {
      const id = params[param] as number;
      const parsed = parseApiBody(spec.schema, body);
      if (!parsed.ok) {
        return (await spec.exists(id))
          ? apiErrorResponse(parsed.error)
          : apiFailureResponse(record.api.label, { kind: "not-found" });
      }
      const moved = await spec.move(id, parsed.value);
      return moved.ok
        ? jsonResponse({
            [responseKey]: recordWireRow(moved.value, spec.stripKeys),
          })
        : apiFailureResponse(
            record.api.label,
            refusalVerdict(spec.refusals, moved.error),
          );
    });
};

/* jscpd:ignore-start -- static stock API table metadata */
const STOCK_API_META = {
  item: { stripKeys: ["sku_index"] as const, table: tables.stock_items },
  location: {
    stripKeys: ["path_index"] as const,
    table: tables.stock_locations,
  },
} as const;
/* jscpd:ignore-end */

type StockKind = keyof typeof STOCK_API_META;

/** The options of the JSON API of one stock record: the status route, the
 *  private keys to leave out, and the revision-checked body reads. `kind`
 *  names the fields, so `update` must take their input. The machine of
 *  `status` gives the schema of the body, so its `move` must take the
 *  command of that machine. */
const stockApiOptions = <
  Kind extends StockKind,
  Row extends { readonly id: number; name: string },
  Schema extends v.GenericSchema,
  Failure extends string,
>(
  kind: Kind,
  record: RecordSurface & {
    readonly activityName: string;
    readonly api: { readonly label: string };
  },
  load: (tx: TxScope, id: number) => Promise<Row>,
  update: RevisionUpdater<(typeof STOCK_SYSTEM.fields)[Kind], Row, Failure>,
  status: {
    readonly machine: { readonly TransitionSchema: Schema };
    readonly move: StatusMove<v.InferOutput<Schema>, Row, Failure>;
    readonly refusals: RefusalWords<NoInfer<Failure>>;
  },
) => {
  const meta = STOCK_API_META[kind];
  const stripKeys: (typeof STOCK_API_META)[Kind]["stripKeys"] = meta.stripKeys;
  return {
    customHandlers: {
      transition: transitionRoute(record, {
        exists: stockRowExistsPrimary(meta.table),
        move: status.move,
        refusals: status.refusals,
        schema: status.machine.TransitionSchema,
        stripKeys,
      }),
    },
    stripKeys,
    ...revisionMappers({
      activityName: record.activityName,
      fields: STOCK_SYSTEM.fields[kind],
      load,
      update,
      words: status.refusals,
    }),
  };
};

export const stockLocationApiRoutes = recordApi(
  stockLocationRecord,
  stockApiOptions(
    "location",
    stockLocationRecord,
    readStockLocationOn,
    stockLocationWrites.updateFrom,
    stockLocationStatus,
  ),
);

const itemPolicy = recordJsonPolicy(stockItemRecord.list);
const itemExistsPrimary = stockRowExistsPrimary(tables.stock_items);

const wireAccessory = (link: StockItemAccessory) => recordWireRow(link, []);

const accessoryFailure = (error: StockAccessoryFailure): Response =>
  apiFailureResponse(
    stockItemRecord.api.label,
    refusalVerdict(stockItemAccessoryRefusals, error),
  );

const accessoryAnswer = (
  result: Result<StockItemAccessory, StockAccessoryFailure>,
  status = 200,
): Response =>
  result.ok
    ? jsonResponse({ accessory: wireAccessory(result.value) }, status)
    : accessoryFailure(result.error);

const itemRoute =
  (
    run: (
      itemId: number,
      accessoryId: number,
      body: Record<string, unknown>,
    ) => Promise<Response>,
  ): RouteHandlerFn =>
  (request, params) =>
    withAuth(request, itemPolicy, (_session, body) =>
      run(params.itemId as number, params.accessoryId as number, body),
    );

/** Parse an accessory request body, answering 404 when the parent item is
 *  missing so invalid bodies still distinguish missing items from bad input. */
const withAccessoryBody = <Schema extends v.GenericSchema>(
  schema: Schema,
  run: (
    itemId: number,
    accessoryId: number,
    parsed: v.InferOutput<Schema>,
  ) => Promise<Response>,
): RouteHandlerFn =>
  itemRoute(async (itemId, accessoryId, body) => {
    const parsed = parseApiBody(schema, body);
    if (!parsed.ok) {
      return (await itemExistsPrimary(itemId))
        ? apiErrorResponse(parsed.error)
        : apiFailureResponse(stockItemRecord.api.label, { kind: "not-found" });
    }
    return await run(itemId, accessoryId, parsed.value);
  });

const handleAccessoryList = itemRoute(async (itemId) => {
  const links = await getStockItemKitLinks(itemId);
  return links === null
    ? apiFailureResponse(stockItemRecord.api.label, { kind: "not-found" })
    : jsonResponse({
        accessories: links.accessories.map(wireAccessory),
        parents: links.parents.map(wireAccessory),
      });
});

const handleAccessoryCreate = withAccessoryBody(
  stockItemApi.children.accessories.createBodySchema,
  async (itemId, _accessoryId, parsed) =>
    accessoryAnswer(
      await attachStockItemAccessory(itemId, {
        accessoryItemId: parsed.accessory_item_id,
        ...kitOptionsFromWire(parsed),
      }),
      201,
    ),
);

const handleAccessoryUpdate = withAccessoryBody(
  stockItemApi.children.accessories.updateBodySchema,
  async (itemId, accessoryId, parsed) =>
    accessoryAnswer(
      await updateStockItemAccessory(
        itemId,
        accessoryId,
        kitOptionsFromWire(parsed),
      ),
    ),
);

const handleAccessoryDelete = itemRoute(async (itemId, accessoryId, body) => {
  const parsed = v.safeParse(DeleteBodySchema, body);
  const detached = await detachStockItemAccessoryConfirmed(
    itemId,
    accessoryId,
    parsed.success ? parsed.output.confirm_identifier : null,
  );
  if (detached.ok) return jsonResponse({ status: "ok" });
  return detached.error === "confirmation_mismatch"
    ? apiErrorResponse(identifierMismatchMessage("Accessory name"))
    : accessoryFailure(detached.error);
});

const itemOptions = stockApiOptions(
  "item",
  stockItemRecord,
  readStockItemOn,
  stockItemWrites.updateFrom,
  stockItemStatus,
);

export const stockItemApiRoutes = recordApi(
  { ...stockItemRecord, getAll: getAllStockItems },
  {
    ...itemOptions,
    childHandlers: {
      accessories: {
        create: handleAccessoryCreate,
        delete: handleAccessoryDelete,
        update: handleAccessoryUpdate,
      },
    },
    customHandlers: {
      ...itemOptions.customHandlers,
      accessories: handleAccessoryList,
    },
  },
);
