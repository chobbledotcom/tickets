/**
 * Admin JSON API routes for stock locations and stock items — accessible via
 * API key or cookie+CSRF. The audience and the writes come from each record.
 * The body reads come from the fields of each record.
 */

import type * as v from "valibot";
import { ATTRIBUTE_OPTION_LINKS } from "#db/attributes.ts";
import type { TxScope } from "#db/client.ts";
import { tables } from "#db/select/tables.ts";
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
import { requiredMapValue } from "#fp";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { withAuth } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import { adminApiIdParam } from "#shared/admin-api-resources.ts";
import {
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
import type { StatusMove } from "#shared/stock/status-machine.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { stockItemLinkApi } from "./api-stock-links.ts";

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
    toCreateInput: (
      body: Record<string, unknown> & {
        attribute_option_ids?: number[] | undefined;
      },
    ) => {
      const read = toCreateInput(body);
      return read.ok
        ? okResult({
            ...read.value,
            attributeOptionIds: body.attribute_option_ids,
            expectedRevision: null,
          })
        : read;
    },
    updateFromBody: (
      id: number,
      body: Record<string, unknown> & {
        attribute_option_ids?: number[] | undefined;
        revision?: number | undefined;
      },
    ) => {
      const revision = body.revision ?? null;
      const input = async (tx: TxScope) => {
        const read = readOpenBody(spec.fields, body, await spec.load(tx, id));
        if (!read.ok) throw new TransactionValidationError(read.error);
        refuseTheWriteOn(fieldsTooLongErrorOrNull(spec.fields, read.value));
        return {
          ...read.value,
          attributeOptionIds: body.attribute_option_ids,
          expectedRevision: revision,
        };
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
    optionIds: (id: number) => Promise<number[]>;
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
            [responseKey]: {
              ...recordWireRow(moved.value, spec.stripKeys),
              attribute_option_ids: await spec.optionIds(moved.value.id),
            },
          })
        : apiFailureResponse(
            record.api.label,
            refusalVerdict(spec.refusals, moved.error),
          );
    });
};

/* jscpd:ignore-start -- static stock API table metadata */
const STOCK_API_META = {
  item: {
    attributeKind: "stock_item" as const,
    stripKeys: ["sku_index"] as const,
    table: tables.stock_items,
  },
  location: {
    attributeKind: "stock_location" as const,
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
  const optionLinks = ATTRIBUTE_OPTION_LINKS[meta.attributeKind];
  return {
    customHandlers: {
      transition: transitionRoute(record, {
        exists: stockRowExistsPrimary(meta.table),
        move: status.move,
        optionIds: (id) => optionLinks.getIds(id),
        refusals: status.refusals,
        schema: status.machine.TransitionSchema,
        stripKeys,
      }),
    },
    hydrate: async (rows: readonly Row[]) => {
      const optionIdsByRow = await optionLinks.getIdsByKeys(
        rows.map((row) => row.id),
      );
      return new Map(
        rows.map((row) => [
          row.id,
          { attribute_option_ids: requiredMapValue(optionIdsByRow, row.id) },
        ]),
      );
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
    childHandlers: stockItemLinkApi.childHandlers,
    customHandlers: {
      ...itemOptions.customHandlers,
      ...stockItemLinkApi.customHandlers,
    },
  },
);
