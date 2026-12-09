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
  getStockItemKitLinks,
  kitLinkOps,
  type StockItemAccessory,
  updateStockItemAccessory,
} from "#db/stock/accessories.ts";
import {
  attachStockItemListing,
  getStockItemListings,
  listingLinkOps,
  type StockItemListing,
  updateStockItemListing,
} from "#db/stock/item-listings.ts";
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
import type { RouteHandlerFn, RouteParams } from "#routes/router.ts";
import {
  adminApiIdParam,
  DeleteBodySchema,
} from "#shared/admin-api-resources.ts";
import { stockItemApi } from "#shared/admin-api-stock.ts";
import {
  stockItemAccessoryRefusals,
  stockItemListingRefusals,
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
import type { StockItemListingFailure } from "#shared/stock/item-listings.ts";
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

const wireLink = (link: StockItemAccessory | StockItemListing) =>
  recordWireRow(link, []);

const itemNotFound = (): Response =>
  apiFailureResponse(stockItemRecord.api.label, { kind: "not-found" });

const itemChildFailure = async <Failure extends string>(
  refusals: RefusalWords<Failure>,
  error: Failure,
  linkParentId?: number,
): Promise<Response> => {
  const verdict = refusalVerdict(refusals, error);
  const label =
    verdict.kind === "not-found" &&
    linkParentId !== undefined &&
    (await itemExistsPrimary(linkParentId))
      ? "Link"
      : stockItemRecord.api.label;
  return apiFailureResponse(label, verdict);
};

const itemChildAnswer = <
  Row extends StockItemAccessory | StockItemListing,
  Failure extends string,
>(
  key: "accessory" | "listing",
  refusals: RefusalWords<Failure>,
  result: Result<Row, Failure>,
  status: number,
  linkParentId?: number,
): Response | Promise<Response> =>
  result.ok
    ? jsonResponse({ [key]: wireLink(result.value) }, status)
    : itemChildFailure(refusals, result.error, linkParentId);

const itemChildRoute =
  (
    run: (
      itemId: number,
      params: RouteParams,
      body: Record<string, unknown>,
    ) => Promise<Response>,
  ): RouteHandlerFn =>
  (request, params) =>
    withAuth(request, itemPolicy, (_session, body) =>
      run(params.itemId as number, params, body),
    );

/** Parse a child link request body, answering 404 when the stock item is
 *  missing so invalid bodies still distinguish missing items from bad input. */
const withItemChildBody = <Schema extends v.GenericSchema>(
  schema: Schema,
  run: (
    itemId: number,
    params: RouteParams,
    parsed: v.InferOutput<Schema>,
  ) => Promise<Response>,
): RouteHandlerFn =>
  itemChildRoute(async (itemId, params, body) => {
    const parsed = parseApiBody(schema, body);
    if (!parsed.ok) {
      return (await itemExistsPrimary(itemId))
        ? apiErrorResponse(parsed.error)
        : itemNotFound();
    }
    return await run(itemId, params, parsed.value);
  });

const itemChildHandlers = <
  ChildName extends keyof typeof stockItemApi.children,
  Row extends StockItemAccessory | StockItemListing,
  Failure extends string,
>(spec: {
  readonly child: ChildName;
  readonly create: (
    itemId: number,
    parsed: v.InferOutput<
      (typeof stockItemApi.children)[ChildName]["createBodySchema"]
    >,
  ) => Promise<Result<Row, Failure>>;
  readonly detach: (
    itemId: number,
    childId: number,
    confirmation: string | null,
  ) => Promise<Result<void, Failure | "confirmation_mismatch">>;
  readonly label: string;
  readonly refusals: RefusalWords<Failure>;
  readonly responseKey: "accessory" | "listing";
  readonly update: (
    itemId: number,
    childId: number,
    parsed: v.InferOutput<
      (typeof stockItemApi.children)[ChildName]["updateBodySchema"]
    >,
  ) => Promise<Result<Row, Failure>>;
}) => {
  const childSpec = stockItemApi.children[spec.child];
  return {
    create: withItemChildBody(
      childSpec.createBodySchema,
      async (itemId, _params, parsed) =>
        itemChildAnswer(
          spec.responseKey,
          spec.refusals,
          await spec.create(itemId, parsed),
          201,
        ),
    ),
    delete: itemChildRoute(async (itemId, params, body) => {
      const parsed = v.safeParse(DeleteBodySchema, body);
      const detached = await spec.detach(
        itemId,
        params[childSpec.idParam] as number,
        parsed.success ? parsed.output.confirm_identifier : null,
      );
      if (detached.ok) return jsonResponse({ status: "ok" });
      return detached.error === "confirmation_mismatch"
        ? apiErrorResponse(identifierMismatchMessage(spec.label))
        : itemChildFailure(spec.refusals, detached.error, itemId);
    }),
    update: withItemChildBody(
      childSpec.updateBodySchema,
      async (itemId, params, parsed) =>
        itemChildAnswer(
          spec.responseKey,
          spec.refusals,
          await spec.update(
            itemId,
            params[childSpec.idParam] as number,
            parsed,
          ),
          200,
          itemId,
        ),
    ),
  };
};

const handleAccessoryList = itemChildRoute(async (itemId) => {
  const links = await getStockItemKitLinks(itemId);
  return links === null
    ? itemNotFound()
    : jsonResponse({
        accessories: links.accessories.map(wireLink),
        parents: links.parents.map(wireLink),
      });
});

const handleListingList = itemChildRoute(async (itemId) => {
  const listings = await getStockItemListings(itemId);
  return listings === null
    ? itemNotFound()
    : jsonResponse({ listings: listings.map(wireLink) });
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
      accessories: itemChildHandlers<
        "accessories",
        StockItemAccessory,
        StockAccessoryFailure
      >({
        child: "accessories",
        create: (itemId, parsed) =>
          attachStockItemAccessory(itemId, {
            accessoryItemId: parsed.accessory_item_id,
            ...kitOptionsFromWire(parsed),
          }),
        detach: kitLinkOps.detachConfirmed,
        label: "Accessory name",
        refusals: stockItemAccessoryRefusals,
        responseKey: "accessory",
        update: (itemId, accessoryId, parsed) =>
          updateStockItemAccessory(
            itemId,
            accessoryId,
            kitOptionsFromWire(parsed),
          ),
      }),
      listings: itemChildHandlers<
        "listings",
        StockItemListing,
        StockItemListingFailure
      >({
        child: "listings",
        create: (itemId, parsed) =>
          attachStockItemListing(
            itemId,
            parsed.listing_id,
            parsed.quantity_required,
          ),
        detach: listingLinkOps.detachConfirmed,
        label: "Listing name",
        refusals: stockItemListingRefusals,
        responseKey: "listing",
        update: (itemId, listingId, parsed) =>
          updateStockItemListing(itemId, listingId, parsed.quantity_required),
      }),
    },
    customHandlers: {
      ...itemOptions.customHandlers,
      accessories: handleAccessoryList,
      listings: handleListingList,
    },
  },
);
