/**
 * Admin JSON API routes for stock locations and stock items — accessible via
 * API key or cookie+CSRF. The audience and the writes come from each record.
 * The body reads come from the fields of each record.
 */

import type * as v from "valibot";
import { tables } from "#db/select/tables.ts";
import { readStockSnapshots } from "#db/stock/attribute-snapshot.ts";
import { getStockLocationSnapshots } from "#db/stock/locations.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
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
import {
  recordApi,
  recordJsonPolicy,
  recordWireRow,
} from "#shared/rest/record-api.ts";
import {
  type RefusalWords,
  refusalVerdict,
} from "#shared/rest/record-command.ts";
import { apiFailureResponse } from "#shared/rest/record-failure.ts";
import type { RecordSurface } from "#shared/rest/record-surface.ts";
import type { StatusMove } from "#shared/stock/status-machine.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { StockTargetKind } from "#shared/stock/targets.ts";
import { stockAttachmentApi } from "./api-stock-attachments.ts";
import { stockItemLinkApi } from "./api-stock-links.ts";
import { STOCK_EDITS } from "./stock-edit.ts";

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

const STOCK_PRIVATE_KEYS = {
  stock_item: ["sku_index"],
  stock_location: ["path_index"],
} as const;

/** The options of the JSON API of one stock record: the status route, the
 *  private keys to leave out, and the revision-checked body reads. `kind`
 *  names the fields, so `update` must take their input. The machine of
 *  `status` gives the schema of the body, so its `move` must take the
 *  command of that machine. */
const stockApiOptions = <
  Kind extends StockTargetKind,
  Row extends { readonly id: number; name: string },
  Schema extends v.GenericSchema,
  Failure extends string,
>(
  kind: Kind,
  record: RecordSurface & {
    readonly api: { readonly label: string };
  },
  status: {
    readonly machine: { readonly TransitionSchema: Schema };
    readonly move: StatusMove<v.InferOutput<Schema>, Row, Failure>;
    readonly refusals: RefusalWords<NoInfer<Failure>>;
  },
) => {
  const meta = STOCK_SYSTEM.targets[kind];
  const stripKeys = STOCK_PRIVATE_KEYS[kind];
  return {
    customHandlers: {
      ...stockAttachmentApi(kind),
      transition: transitionRoute(record, {
        exists: stockRowExistsPrimary(tables[meta.table]),
        move: status.move,
        refusals: status.refusals,
        schema: status.machine.TransitionSchema,
        stripKeys,
      }),
    },
    stripKeys,
  };
};

export const stockLocationApiRoutes = recordApi(
  {
    ...stockLocationRecord,
    getAll: () => getStockLocationSnapshots(),
    load: async (id) => (await getStockLocationSnapshots(id))[0] ?? null,
  },
  {
    ...STOCK_EDITS.stock_location,
    ...stockApiOptions(
      "stock_location",
      stockLocationRecord,
      stockLocationStatus,
    ),
  },
);

const itemOptions = stockApiOptions(
  "stock_item",
  stockItemRecord,
  stockItemStatus,
);

export const stockItemApiRoutes = recordApi(
  {
    ...stockItemRecord,
    getAll: () => readStockSnapshots("stock_item"),
    load: async (id) => (await readStockSnapshots("stock_item", id))[0] ?? null,
  },
  {
    ...itemOptions,
    ...STOCK_EDITS.stock_item,
    childHandlers: stockItemLinkApi.childHandlers,
    customHandlers: {
      ...itemOptions.customHandlers,
      ...stockItemLinkApi.customHandlers,
    },
  },
);
