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
import { t } from "#i18n";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { type AuthSession, withAuth } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { apiFaultText, readParam } from "#shared/param-faults.ts";
import {
  stockItemRecord,
  stockItemRefusals,
  stockItemStatus,
} from "#shared/records/stock-items.ts";
import {
  stockLocationRecord,
  stockLocationStatus,
} from "#shared/records/stock-locations.ts";
import type { HydratedRows } from "#shared/rest/crud-api-types.ts";
import {
  answerParsed,
  apiRowBodyRoute,
  jsonReadRoute,
  parseApiBody,
} from "#shared/rest/crud-parsers.ts";
import {
  recordApi,
  recordJsonPolicy,
  recordWireRow,
} from "#shared/rest/record-api.ts";
import type { RefusalWords } from "#shared/rest/record-command.ts";
import { apiRefusalResponse } from "#shared/rest/record-failure.ts";
import type { RecordSurface } from "#shared/rest/record-surface.ts";
import {
  customResourceRoutes,
  gatedByFeature,
} from "#shared/rest/resource-feature.ts";
import { isCatalogImpactRefusal } from "#shared/stock/forecast/catalog-impact.ts";
import { WarehouseScanQuerySpec } from "#shared/stock/labels-and-scans.ts";
import { canSendItemEvent } from "#shared/stock/machines.ts";
import type { StatusMove } from "#shared/stock/status-machine.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { StockTargetKind } from "#shared/stock/targets.ts";
import {
  StockItemTransitionCommandSchema,
  wireStockSummary,
  wireWarehouseLabels,
  wireWarehouseScanConflict,
  wireWarehouseScanResult,
} from "#shared/stock/wire.ts";
import { isStaffRole } from "#types";
import {
  handleWarehouseForecast,
  handleWarehouseForecastApprove,
  stockAllocationApiRoutes,
} from "./api-allocations.ts";
import { stockAttachmentApi } from "./api-attachments.ts";
import { stockHoldApiRoutes } from "./api-holds.ts";
import { stockItemLinkApi } from "./api-links.ts";
import { stockPoolApiRoutes } from "./api-pools.ts";
import {
  handleStockItemMove,
  handleWarehouseInspect,
  STOCK_PRIVATE_KEYS,
  stockItemRowBodyRoute,
  stockRecordNotFound,
} from "./api-scanner.ts";
import { STOCK_EDITS, updateStockItemFromApiBody } from "./edit.ts";
import {
  bodyConfirmImpact,
  catalogImpactApiResponse,
} from "./impact-response.ts";

/** The row that a status command answers. `replayed` says that an earlier
 *  command with the same replay key wrote it. */
type MovedRow = { readonly id: number; readonly replayed: boolean };

/** The route that moves one row to the status that the event of the body
 *  names. The write reads the row on the primary inside its transaction, so
 *  a replica behind the primary does not answer 404. A refused body still
 *  answers 404 when no row holds the id on the primary. `forbid` answers the
 *  refusal of a command that this session must not send. */
const transitionRoute = <
  Row extends MovedRow,
  Schema extends v.GenericSchema,
  Failure extends string,
>(
  record: RecordSurface & { readonly api: { readonly label: string } },
  spec: {
    exists: (id: number) => Promise<boolean>;
    forbid?:
      | ((
          command: v.InferOutput<Schema>,
          session: AuthSession,
        ) => string | null)
      | undefined;
    hydrateAfterWrite?:
      | ((rows: readonly Row[]) => Promise<HydratedRows>)
      | undefined;
    move: StatusMove<v.InferOutput<Schema>, Row, Failure>;
    policy: ReturnType<typeof recordJsonPolicy>;
    refusals: RefusalWords<NoInfer<Failure>>;
    schema: Schema;
    stripKeys: readonly string[];
  },
): RouteHandlerFn => {
  const responseKey = record.api.label.toLowerCase();
  return apiRowBodyRoute(
    {
      exists: spec.exists,
      label: record.api.label,
      policy: spec.policy,
      schema: spec.schema,
    },
    async (id, command, _params, session) => {
      const forbidden = spec.forbid?.(command, session) ?? null;
      if (forbidden !== null) return apiErrorResponse(forbidden, 403);
      const moved = await spec.move(id, command);
      if (!moved.ok) {
        return apiRefusalResponse(record.api.label, spec.refusals, moved.error);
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
        replayed,
      });
    },
  );
};

/** The options of the JSON API of one stock record: the status route, the
 *  private keys to leave out, and the revision-checked body reads. `kind`
 *  names the fields, so `update` must take their input. `status.schema`
 *  reads the body, so `status.move` must take the command that it gives.
 *  `status.policy` names who can send a status command, when that is not
 *  the audience of the record. */
const stockApiOptions = <
  Kind extends StockTargetKind,
  Row extends MovedRow & { name: string },
  Schema extends v.GenericSchema,
  Failure extends string,
>(
  kind: Kind,
  record: RecordSurface & {
    readonly api: { readonly label: string };
  },
  status: {
    readonly forbid?: (
      command: v.InferOutput<Schema>,
      session: AuthSession,
    ) => string | null;
    readonly move: StatusMove<v.InferOutput<Schema>, Row, Failure>;
    readonly policy?: ReturnType<typeof recordJsonPolicy>;
    readonly refusals: RefusalWords<NoInfer<Failure>>;
    readonly schema: Schema;
  },
  hydrateAfterWrite?: (rows: readonly Row[]) => Promise<HydratedRows>,
) => {
  const meta = STOCK_SYSTEM.targets[kind];
  const exists = stockRowExistsPrimary(tables[meta.table]);
  const stripKeys = STOCK_PRIVATE_KEYS[kind];
  return {
    customHandlers: {
      ...stockAttachmentApi(kind),
      transition: transitionRoute(record, {
        exists,
        forbid: status.forbid,
        hydrateAfterWrite,
        move: status.move,
        policy: status.policy ?? recordJsonPolicy(record.list),
        refusals: status.refusals,
        schema: status.schema,
        stripKeys,
      }),
    },
    existsForUpdate: exists,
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
      {
        ...stockLocationStatus,
        schema: stockLocationStatus.machine.TransitionSchema,
      },
      hydrateLocationWrite,
    ),
    hydrate: hydrateLocationRead,
    hydrateAfterWrite: hydrateLocationWrite,
  },
);

/** Door staff send the status commands of an item from the scanner. Only
 *  staff send a staff-only event. */
const itemOptions = stockApiOptions("stock_item", stockItemRecord, {
  forbid: (command, session) =>
    canSendItemEvent(isStaffRole(session.adminLevel), command.event)
      ? null
      : t("stock.item.error.staff_only_event"),
  move: stockItemStatus.move,
  policy: recordJsonPolicy("stockScanner"),
  refusals: stockItemStatus.refusals,
  schema: StockItemTransitionCommandSchema,
});

const handleStockItemList = jsonReadRoute(
  stockItemRecord.list,
  async (request) => {
    const {
      errors: [fault],
      filters,
    } = parseStockRequestFilters(request);
    if (fault) return apiErrorResponse(apiFaultText(fault));
    const result = await queryFilteredStockItems(filters, {
      columns: wholeStockItems,
      includeKitReadiness: filters.kitState !== null,
      includeListMeta: false,
    });
    const optionIdsByItem =
      await ATTRIBUTE_OPTION_LINKS.stock_item.getIdsByKeys(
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
  },
);

const handleStockItemUpdate = stockItemRowBodyRoute(
  stockItemRecord.list,
  ADMIN_API_RESOURCES["stock-items"].updateBodySchema,
  async (id, parsed) => {
    const body = parsed as Record<string, unknown>;
    const saved = await updateStockItemFromApiBody(id, body);
    if (!saved.ok) {
      if ("validationError" in saved) {
        return apiErrorResponse(saved.validationError);
      }
      if (isCatalogImpactRefusal(saved.error)) {
        return catalogImpactApiResponse(
          saved.error.impact,
          bodyConfirmImpact(body) !== undefined,
        );
      }
      return apiRefusalResponse(
        stockItemRecord.api.label,
        stockItemRefusals,
        saved.error,
      );
    }
    return jsonResponse({
      item: recordWireRow(saved.value, STOCK_PRIVATE_KEYS.stock_item),
    });
  },
);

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
      },
    },
  ),
  ...gatedByFeature(ADMIN_API_RESOURCES["stock-items"], {
    "GET /api/admin/stock-items": handleStockItemList,
    "PUT /api/admin/stock-items/:itemId": handleStockItemUpdate,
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
    approveForecast: handleWarehouseForecastApprove,
    forecast: handleWarehouseForecast,
    inspect: handleWarehouseInspect,
    labels: jsonReadRoute(stockItemRecord.list, async (request) => {
      const loaded = await loadStockLabelsForParams(
        new URL(request.url).searchParams,
      );
      if (!loaded.ok) return apiErrorResponse(apiFaultText(loaded.error));
      if (loaded.value === null) return stockRecordNotFound();
      return jsonResponse(wireWarehouseLabels(loaded.value));
    }),
    scan: jsonReadRoute("stockScanner", async (request) => {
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
      if (lookup.kind === "not_found") return stockRecordNotFound();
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
    }),
    settings: jsonReadRoute(stockItemRecord.list, () =>
      jsonResponse(warehouseSettingsPayload()),
    ),
    updateSettings: (request) =>
      withAuth(
        request,
        recordJsonPolicy("settingsWarehouse"),
        (_session, body) =>
          answerParsed(
            parseApiBody(WAREHOUSE_CUSTOM.updateSettings.bodySchema, body),
            async ({ reserved_ready_for_kit: ready }) => {
              await settings.update.warehouseReservedReady(ready);
              await logActivity("Warehouse settings updated");
              return jsonResponse(warehouseSettingsPayload());
            },
          ),
      ),
  };

const warehouseSettingsApiRoutes = customResourceRoutes(
  ADMIN_API_RESOURCES.warehouse,
  warehouseHandlers,
);

export const warehouseApiRoutes = {
  ...stockAllocationApiRoutes,
  ...stockHoldApiRoutes,
  ...stockItemApiRoutes,
  ...stockLocationApiRoutes,
  ...stockPoolApiRoutes,
  ...warehouseSettingsApiRoutes,
};
