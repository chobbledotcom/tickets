/**
 * Admin JSON API routes for stock locations and stock items — accessible via
 * API key or cookie+CSRF. The audience and the writes come from each record.
 * The body reads come from the fields of each record.
 */

import * as v from "valibot";
import { logActivity } from "#db/activity-log.ts";
import { ATTRIBUTE_OPTION_LINKS } from "#db/attributes.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { settings } from "#db/settings.ts";
import { readStockSnapshots } from "#db/stock/attribute-snapshot.ts";
import { loadStockLabelsForParams } from "#db/stock/labels.ts";
import { getStockLocationSnapshots } from "#db/stock/locations.ts";
import {
  hydrateLocationCapacity,
  parseStockRequestFilters,
  queryFilteredStockItems,
  wholeStockItems,
} from "#db/stock/query.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { resolveWarehouseScan } from "#db/stock/scan.ts";
import { requiredMapValue } from "#fp";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { withAuth } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import {
  ADMIN_API_RESOURCES,
  adminApiIdParam,
} from "#shared/admin-api-resources.ts";
import { apiFaultText, readParam } from "#shared/param-faults.ts";
import {
  stockItemRecord,
  stockItemStatus,
} from "#shared/records/stock-items.ts";
import {
  stockLocationRecord,
  stockLocationStatus,
} from "#shared/records/stock-locations.ts";
import { requireValue } from "#shared/required-value.ts";
import type { HydratedRows } from "#shared/rest/crud-api-types.ts";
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
import { gatedByFeature } from "#shared/rest/resource-feature.ts";
import { WarehouseScanQuerySpec } from "#shared/stock/labels-and-scans.ts";
import type { StatusMove } from "#shared/stock/status-machine.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { StockTargetKind } from "#shared/stock/targets.ts";
import {
  StockItemTransitionBodySchema,
  wireStockSummary,
  wireWarehouseLabels,
  wireWarehouseScanConflict,
  wireWarehouseScanResult,
} from "#shared/stock/wire.ts";
import { stockAttachmentApi } from "./api-stock-attachments.ts";
import { stockItemLinkApi, stockRowBodyRoute } from "./api-stock-links.ts";
import {
  handleStockItemMove,
  handleWarehouseInspect,
  isStaffSession,
  STOCK_PRIVATE_KEYS,
} from "./api-stock-scanner.ts";
import { STOCK_EDITS } from "./stock-edit.ts";

type ReplayableRow = { readonly id: number; readonly replayed?: true };

/** The route that moves one row to the status that the event of the body
 *  names. The write reads the row on the primary inside its transaction, so
 *  a replica behind the primary does not answer 404. A refused body still
 *  answers 404 when no row holds the id on the primary. */
const transitionRoute = <
  Row extends ReplayableRow,
  Schema extends v.GenericSchema,
  Failure extends string,
>(
  record: RecordSurface & { readonly api: { readonly label: string } },
  spec: {
    exists: (id: number) => Promise<boolean>;
    forbid?: (
      parsed: v.InferOutput<Schema>,
      session: Parameters<Parameters<typeof withAuth>[2]>[0],
    ) => Response | null;
    hydrateAfterWrite?:
      | ((rows: readonly Row[]) => Promise<HydratedRows>)
      | undefined;
    mapCommand?: (parsed: v.InferOutput<Schema>) => unknown;
    move: StatusMove<never, Row, Failure>;
    policy?: ReturnType<typeof recordJsonPolicy>;
    refusals: RefusalWords<NoInfer<Failure>>;
    schema: Schema;
    stripKeys: readonly string[];
  },
): RouteHandlerFn => {
  const responseKey = record.api.label.toLowerCase();
  return stockRowBodyRoute(
    {
      exists: spec.exists,
      idParam: adminApiIdParam(record.api.label),
      label: record.api.label,
      policy: spec.policy ?? recordJsonPolicy(record.list),
      schema: spec.schema,
    },
    async (id, parsed, _params, session) => {
      const forbidden = spec.forbid?.(parsed, session) ?? null;
      if (forbidden !== null) return forbidden;
      const command = (spec.mapCommand?.(parsed) ?? parsed) as never;
      const moved = await spec.move(id, command);
      if (!moved.ok) {
        return apiFailureResponse(
          record.api.label,
          refusalVerdict(spec.refusals, moved.error),
        );
      }
      const { replayed, ...row } = moved.value;
      const extra = (await spec.hydrateAfterWrite?.([moved.value]))?.get(
        moved.value.id,
      );
      return jsonResponse({
        [responseKey]: {
          ...recordWireRow(row, spec.stripKeys),
          ...(extra ?? {}),
        },
        ...(replayed ? { replayed: true } : {}),
      });
    },
  );
};

/** The options of the JSON API of one stock record: the status route, the
 *  private keys to leave out, and the revision-checked body reads. `kind`
 *  names the fields, so `update` must take their input. The machine of
 *  `status` gives the schema of the body, so its `move` must take the
 *  command of that machine. */
const stockApiOptions = <
  Kind extends StockTargetKind,
  Row extends ReplayableRow & { name: string },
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
  hydrateAfterWrite?: (rows: readonly Row[]) => Promise<HydratedRows>,
) => {
  const meta = STOCK_SYSTEM.targets[kind];
  const stripKeys = STOCK_PRIVATE_KEYS[kind];
  return {
    customHandlers: {
      ...stockAttachmentApi(kind),
      transition: transitionRoute(record, {
        exists: stockRowExistsPrimary(tables[meta.table]),
        hydrateAfterWrite,
        move: status.move as StatusMove<never, Row, Failure>,
        refusals: status.refusals,
        schema: status.machine.TransitionSchema,
        stripKeys,
      }),
    },
    stripKeys,
  };
};

const hydrateLocationRead = hydrateLocationCapacity(false);
const hydrateLocationWrite = hydrateLocationCapacity(true);

const stockLocationApiRoutes = recordApi(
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
      hydrateLocationWrite,
    ),
    hydrate: hydrateLocationRead,
    hydrateAfterWrite: hydrateLocationWrite,
  },
);

const itemOptions = stockApiOptions(
  "stock_item",
  stockItemRecord,
  stockItemStatus,
);

const warehouseReadRoute =
  (
    run: (request: Request) => Response | Promise<Response>,
    destination: Parameters<typeof recordJsonPolicy>[0] = stockItemRecord.list,
  ): RouteHandlerFn =>
  (request) =>
    withAuth(request, recordJsonPolicy(destination), () => run(request));

const handleStockItemList = warehouseReadRoute(async (request) => {
  const { errors, filters } = parseStockRequestFilters(request);
  if (errors.length > 0) {
    return apiErrorResponse(
      apiFaultText(requireValue(errors[0], "filter error")),
    );
  }
  const result = await queryFilteredStockItems(filters, {
    columns: wholeStockItems,
    includeKitReadiness: filters.kitState !== null,
    includeListMeta: false,
  });
  const optionIdsByItem = await ATTRIBUTE_OPTION_LINKS.stock_item.getIdsByKeys(
    result.items.map((item) => item.id),
  );
  return jsonResponse({
    "stock-items": result.items.map((item) =>
      recordWireRow(
        {
          ...item,
          attributeOptionIds: requiredMapValue(optionIdsByItem, item.id),
        },
        STOCK_PRIVATE_KEYS.stock_item,
      ),
    ),
    summary: wireStockSummary(result.summary),
  });
});

const stockItemApiRoutes = {
  ...recordApi(
    {
      ...stockItemRecord,
      load: async (id) =>
        (await readStockSnapshots("stock_item", id))[0] ?? null,
    },
    {
      ...itemOptions,
      ...STOCK_EDITS.stock_item,
      childHandlers: stockItemLinkApi.childHandlers,
      customHandlers: {
        ...itemOptions.customHandlers,
        ...stockItemLinkApi.customHandlers,
        move: handleStockItemMove,
        transition: transitionRoute(stockItemRecord, {
          exists: stockRowExistsPrimary(tables.stock_items),
          forbid: (parsed, session) =>
            parsed.event === "retire" && !isStaffSession(session)
              ? apiErrorResponse("Only staff can retire a stock item", 403)
              : null,
          mapCommand: ({ idempotency_key, ...rest }) => ({
            ...rest,
            idempotencyKey: idempotency_key,
          }),
          move: stockItemStatus.move as StatusMove<
            never,
            Awaited<ReturnType<typeof stockItemStatus.move>> extends {
              readonly ok: true;
              readonly value: infer Row;
            }
              ? Row
              : never,
            Parameters<typeof stockItemStatus.refusals.status>[0]
          >,
          policy: recordJsonPolicy("stockScanner"),
          refusals: stockItemStatus.refusals,
          schema: StockItemTransitionBodySchema,
          stripKeys: STOCK_PRIVATE_KEYS.stock_item,
        }),
      },
    },
  ),
  ...gatedByFeature(ADMIN_API_RESOURCES["stock-items"], {
    "GET /api/admin/stock-items": handleStockItemList,
  }),
};

const WAREHOUSE_CUSTOM = ADMIN_API_RESOURCES.warehouse.custom;

const warehouseSettingsPayload = () =>
  v.parse(WAREHOUSE_CUSTOM.settings.responseSchema, {
    warehouse_settings: {
      reserved_ready_for_kit: settingsRead.warehouseReservedReady,
    },
  });

const warehouseHandlers: Record<keyof typeof WAREHOUSE_CUSTOM, RouteHandlerFn> =
  {
    inspect: handleWarehouseInspect,
    labels: warehouseReadRoute(async (request) => {
      const loaded = await loadStockLabelsForParams(
        new URL(request.url).searchParams,
      );
      if (!loaded.ok) return apiErrorResponse(apiFaultText(loaded.error));
      if (loaded.value === null) {
        return apiErrorResponse("Stock record not found", 404);
      }
      return jsonResponse(wireWarehouseLabels(loaded.value));
    }),
    scan: warehouseReadRoute(async (request) => {
      const query = readParam(
        new URL(request.url).searchParams,
        "q",
        WarehouseScanQuerySpec,
      );
      if (!query.ok) return apiErrorResponse(apiFaultText(query.error));
      const lookup = await resolveWarehouseScan(query.value);
      if (lookup.kind === "invalid") {
        return apiErrorResponse(
          "q must be a scan URL, compact token (whi:/whl:), SKU, or location path",
        );
      }
      if (lookup.kind === "not_found") {
        return apiErrorResponse("Stock record not found", 404);
      }
      if (lookup.kind === "ambiguous") {
        return jsonResponse(
          wireWarehouseScanConflict({
            error:
              "q names a stock item and a stock location. Send the scan_url or compact token (whi:/whl:) of one of them.",
            matches: lookup.records,
          }),
          409,
        );
      }
      return jsonResponse(wireWarehouseScanResult(lookup.record));
    }, "stockScanner"),
    settings: warehouseReadRoute(() =>
      jsonResponse(warehouseSettingsPayload()),
    ),
    updateSettings: (request) =>
      withAuth(
        request,
        recordJsonPolicy("settingsWarehouse"),
        async (_session, body) => {
          const parsed = parseApiBody(
            WAREHOUSE_CUSTOM.updateSettings.bodySchema,
            body,
          );
          if (!parsed.ok) return apiErrorResponse(parsed.error);
          const { reserved_ready_for_kit: ready } = parsed.value;
          await settings.update.warehouseReservedReady(ready);
          await logActivity("Warehouse settings updated");
          return jsonResponse(warehouseSettingsPayload());
        },
      ),
  };

const warehouseSettingsApiRoutes = gatedByFeature(
  ADMIN_API_RESOURCES.warehouse,
  Object.fromEntries(
    (Object.keys(WAREHOUSE_CUSTOM) as (keyof typeof WAREHOUSE_CUSTOM)[]).map(
      (key) => {
        const route = WAREHOUSE_CUSTOM[key];
        return [
          `${route.method} /api/admin/${ADMIN_API_RESOURCES.warehouse.path}/${route.subpath}`,
          warehouseHandlers[key],
        ];
      },
    ),
  ),
);

export const warehouseApiRoutes = {
  ...stockItemApiRoutes,
  ...stockLocationApiRoutes,
  ...warehouseSettingsApiRoutes,
};
