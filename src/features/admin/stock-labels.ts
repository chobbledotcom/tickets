/**
 * Admin QR label sheet and authenticated scan redirect routes for warehouse
 * stock items and locations.
 */

import { settingsRead } from "#db/settings/read.ts";
import { loadStockLabelsForParams } from "#db/stock/labels.ts";
import { findStockIdByScanToken } from "#db/stock/scan.ts";
import {
  defineAdminRoutes,
  destinationRoutes,
} from "#routes/admin/route-tables.ts";
import {
  htmlResponse,
  notFoundResponse,
  redirectResponse,
} from "#routes/response.ts";
import { pageGuardAt } from "#routes/route-gates.ts";
import {
  DEFAULT_LABEL_PRESET,
  STOCK_LABEL_PRESETS,
  StockScanTokenSchema,
} from "#shared/stock/labels-and-scans.ts";
import { STOCK_TARGETS, type StockTargetKind } from "#shared/stock/targets.ts";
import { parseOrNull } from "#shared/validation/parse.ts";
import { stockLabelSheetPage } from "#templates/admin/stock/labels.tsx";

const handleStockLabelsGet = (request: Request) =>
  pageGuardAt("stockLabels")(request, async (session) => {
    if (!settingsRead.features.warehouse) return notFoundResponse();
    const params = new URL(request.url).searchParams;
    const loaded = await loadStockLabelsForParams(params);
    if (!loaded.ok) {
      return htmlResponse(
        stockLabelSheetPage({
          error: loaded.error,
          labels: [],
          params,
          preset: STOCK_LABEL_PRESETS[DEFAULT_LABEL_PRESET],
          session,
        }),
        400,
      );
    }
    if (loaded.value === null) return notFoundResponse();
    return htmlResponse(
      stockLabelSheetPage({
        labels: loaded.value.labels,
        params,
        preset: loaded.value.preset,
        session,
      }),
    );
  });

const scanRedirectHandler =
  (kind: StockTargetKind, route: "stockScanItem" | "stockScanLocation") =>
  (request: Request, params: { readonly token: string }) =>
    pageGuardAt(route)(request, async () => {
      if (!settingsRead.features.warehouse) return notFoundResponse();
      const token = parseOrNull(StockScanTokenSchema, params.token);
      if (token === null) return notFoundResponse();
      const id = await findStockIdByScanToken(kind, token);
      return id === null
        ? notFoundResponse()
        : redirectResponse(`${STOCK_TARGETS[kind].basePath}/${id}`);
    });

export const adminHandlers = defineAdminRoutes({
  ...destinationRoutes({
    stockLabels: { get: handleStockLabelsGet },
    stockScanItem: {
      get: scanRedirectHandler("stock_item", "stockScanItem"),
    },
    stockScanLocation: {
      get: scanRedirectHandler("stock_location", "stockScanLocation"),
    },
  }),
});
