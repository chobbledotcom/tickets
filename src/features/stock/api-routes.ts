/**
 * Admin JSON API routes for stock locations and stock items — accessible via
 * API key or cookie+CSRF. The audience and the writes come from each record.
 * The body reads come from the fields of each record.
 */

import * as v from "valibot";
import { logActivity } from "#db/activity-log.ts";
import { readPart } from "#db/fill-together.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { recordsOf } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { settings } from "#db/settings.ts";
import { readStockSnapshots } from "#db/stock/attribute-snapshot.ts";
import { loadStockLabelsForParams } from "#db/stock/labels.ts";
import {
  stockLocationSnapshotPart,
  stockLocationSnapshotsPart,
} from "#db/stock/locations.ts";
import {
  locationCapacityDataPart,
  locationCapacityExtras,
  parseStockRequestFilters,
  queryFilteredStockItems,
  wholeStockItems,
} from "#db/stock/query.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { resolveWarehouseScan } from "#db/stock/scan.ts";
import { apiErrorResponse } from "#features/api/cors.ts";
import { type AuthSession, withAuth } from "#features/auth/index.ts";
import { jsonResponse } from "#features/http/response.ts";
import type { RouteHandlerFn } from "#features/http/router.ts";
import { t } from "#i18n";
import {
  ADMIN_API_RESOURCES,
  adminApiIdParam,
} from "#shared/admin-api/resources.ts";
import { apiFaultText, readApiParams } from "#shared/param-faults.ts";
import { requireValue } from "#shared/required-value.ts";
import type { RecordHydration } from "#shared/rest/crud-api-types.ts";
import { answerParsed, parseApiBody } from "#shared/rest/crud-parsers.ts";
import { bodyMappers } from "#shared/rest/field-reads.ts";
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
import {
  customResourceRoutes,
  gatedByFeature,
} from "#shared/rest/resource-feature.ts";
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
import { stockAttachmentApi } from "./api-attachments.ts";
import { stockHoldApiRoutes } from "./api-holds.ts";
import {
  stockItemLinkApi,
  stockPoolLinkApi,
  stockRowBodyRoute,
} from "./api-links.ts";
import {
  listBookingReservations,
  reservationHandlers,
} from "./api-reservations.ts";
import {
  handleStockItemMove,
  handleWarehouseInspect,
  STOCK_PRIVATE_KEYS,
} from "./api-scanner.ts";
import { STOCK_EDITS } from "./edit.ts";
import { stockItemRecord, stockItemStatus } from "./items-record.ts";
import {
  stockLocationRecord,
  stockLocationStatus,
} from "./locations-record.ts";
import { stockPoolRecord } from "./pools-record.ts";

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
  Extra = void,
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
    hydrate?: RecordHydration<Row, Extra> | undefined;
    move: StatusMove<v.InferOutput<Schema>, Row, Failure>;
    policy: ReturnType<typeof recordJsonPolicy>;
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
      policy: spec.policy,
      schema: spec.schema,
    },
    async (id, command, _params, session) => {
      const forbidden = spec.forbid?.(command, session) ?? null;
      if (forbidden !== null) return apiErrorResponse(forbidden, 403);
      const moved = await spec.move(id, command);
      if (!moved.ok) {
        return apiFailureResponse(
          record.api.label,
          refusalVerdict(spec.refusals, moved.error),
        );
      }
      const { replayed, ...row } = moved.value;
      const { hydrate } = spec;
      const extra = hydrate
        ? (
            await runWithPrimaryReads(async () =>
              hydrate.extras(
                [moved.value],
                await readPart(hydrate.part([moved.value.id])),
              ),
            )
          ).get(moved.value.id)
        : undefined;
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
  Extra = void,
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
  hydrate?: RecordHydration<Row, Extra>,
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
        hydrate,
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

const locationHydration = {
  extras: locationCapacityExtras,
  listPart: () => locationCapacityDataPart(),
  part: () => locationCapacityDataPart(),
};

const stockLocationApiRoutes = recordApi(
  {
    ...stockLocationRecord,
    allPart: () => stockLocationSnapshotsPart(),
    onePart: stockLocationSnapshotPart,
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
      locationHydration,
    ),
    hydrate: locationHydration,
  },
);

const stockPoolApiRoutes = recordApi(
  {
    ...stockPoolRecord,
    allPart: () => recordsOf(tables.stock_pools).allPart(),
  },
  {
    ...bodyMappers(STOCK_SYSTEM.fields.pool),
    ...stockPoolLinkApi,
    deleteInput: (body) => body.confirm_identifier,
    stripKeys: ["name_index"],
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
    includeOptionIds: true,
  });
  return jsonResponse({
    "stock-items": result.items.map((item) =>
      recordWireRow(
        {
          ...item,
          attributeOptionIds: result.optionIdsByItem.get(item.id) ?? [],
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

const parseScanQuery = readApiParams({ q: WarehouseScanQuerySpec });

const warehouseHandlers: Record<keyof typeof WAREHOUSE_CUSTOM, RouteHandlerFn> =
  {
    ...reservationHandlers,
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
    reservations: warehouseReadRoute(listBookingReservations, "attendeeStock"),
    scan: warehouseReadRoute(
      (request) =>
        answerParsed(
          parseScanQuery(new URL(request.url).searchParams),
          async ({ q }) => {
            const lookup = await resolveWarehouseScan(q);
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
          },
        ),
      "stockScanner",
    ),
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

const warehouseSettingsApiRoutes = customResourceRoutes(
  ADMIN_API_RESOURCES.warehouse,
  warehouseHandlers,
);

export const apiHandlers = {
  ...stockHoldApiRoutes,
  ...stockItemApiRoutes,
  ...stockLocationApiRoutes,
  ...stockPoolApiRoutes,
  ...warehouseSettingsApiRoutes,
};
