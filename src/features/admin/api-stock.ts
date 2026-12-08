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
import { withAuth } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import { adminApiIdParam } from "#shared/admin-api-resources.ts";
import {
  stockItemRecord,
  stockItemRefusals,
} from "#shared/records/stock-items.ts";
import {
  stockLocationRecord,
  stockLocationRefusals,
} from "#shared/records/stock-locations.ts";
import { answerParsed, parseApiBody } from "#shared/rest/crud-parsers.ts";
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
 *  a replica behind the primary does not answer 404. */
const transitionRoute = <
  Row extends { readonly id: number },
  Command,
  Failure extends string,
>(
  record: RecordSurface & { readonly api: { readonly label: string } },
  spec: {
    move: StatusMove<Command, Row, Failure>;
    refusals: RefusalWords<NoInfer<Failure>>;
    schema: v.GenericSchema<unknown, Command>;
    stripKeys: readonly string[];
  },
): RouteHandlerFn => {
  const param = adminApiIdParam(record.api.label);
  const policy = recordJsonPolicy(record);
  const responseKey = record.api.label.toLowerCase();
  return (request, params) =>
    withAuth(request, policy, (_session, body) =>
      answerParsed(parseApiBody(spec.schema, body), async (command) => {
        const moved = await spec.move(params[param] as number, command);
        return moved.ok
          ? jsonResponse({
              [responseKey]: recordWireRow(moved.value, spec.stripKeys),
            })
          : apiFailureResponse(
              record.api.label,
              refusalVerdict(spec.refusals, moved.error),
            );
      }),
    );
};

/* jscpd:ignore-start -- static stock API private column list */
const PRIVATE_FIELDS = {
  item: ["sku_index"] as const,
  location: ["path_index"] as const,
} as const;
/* jscpd:ignore-end */

type StockKind = keyof typeof STOCK_SYSTEM.fields;

/** The options of the JSON API of one stock record: the status route, the
 *  private keys to leave out, and the revision-checked body reads. */
const stockApiOptions = <
  Kind extends StockKind,
  Row extends { readonly id: number; name: string },
  Failure extends string,
>(
  kind: Kind,
  record: RecordSurface & {
    readonly activityName: string;
    readonly api: { readonly label: string };
  },
  load: (tx: TxScope, id: number) => Promise<Row>,
  update: RevisionUpdater<(typeof STOCK_SYSTEM.fields)[Kind], Row, Failure>,
  move: StatusMove<
    v.InferOutput<(typeof STOCK_SYSTEM.machines)[Kind]["TransitionSchema"]>,
    Row,
    Failure
  >,
  refusals: RefusalWords<NoInfer<Failure>>,
) => {
  const stripKeys = PRIVATE_FIELDS[kind];
  const fields = STOCK_SYSTEM.fields[kind];
  const schema = STOCK_SYSTEM.machines[kind]
    .TransitionSchema as v.GenericSchema<
    unknown,
    v.InferOutput<(typeof STOCK_SYSTEM.machines)[Kind]["TransitionSchema"]>
  >;
  return {
    customHandlers: {
      transition: transitionRoute(record, {
        move,
        refusals,
        schema,
        stripKeys,
      }),
    },
    stripKeys,
    ...revisionMappers({
      activityName: record.activityName,
      fields,
      load,
      update,
      words: refusals,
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
    transitionStockLocation,
    stockLocationRefusals,
  ),
);

export const stockItemApiRoutes = recordApi(
  { ...stockItemRecord, getAll: getAllStockItems },
  stockApiOptions(
    "item",
    stockItemRecord,
    readStockItemOn,
    stockItemWrites.updateFrom,
    transitionStockItem,
    stockItemRefusals,
  ),
);
