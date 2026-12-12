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
  type StockLabelPage,
  StockScanTokenSchema,
} from "#shared/stock/labels-and-scans.ts";
import { STOCK_TARGETS, type StockTargetKind } from "#shared/stock/targets.ts";
import { parseOrNull } from "#shared/validation/parse.ts";
import { stockLabelSheetPage } from "#templates/admin/stock/labels.tsx";

/** The sheet that a refused request shows: no label, and the message. */
const EMPTY_SHEET: StockLabelPage = {
  labels: [],
  page: 1,
  pageCount: 1,
  preset: STOCK_LABEL_PRESETS[DEFAULT_LABEL_PRESET],
  total: 0,
};

const handleStockLabelsGet = (request: Request) =>
  pageGuardAt("stockLabels")(request, async (session) => {
    if (!settingsRead.features.warehouse) return notFoundResponse();
    const params = new URL(request.url).searchParams;
    const loaded = await loadStockLabelsForParams(params);
    if (!loaded.ok) {
      return htmlResponse(
        stockLabelSheetPage({
          fault: loaded.error,
          params,
          session,
          sheet: EMPTY_SHEET,
        }),
        400,
      );
    }
    if (loaded.value === null) return notFoundResponse();
    return htmlResponse(
      stockLabelSheetPage({
        fault: null,
        params,
        session,
        sheet: loaded.value,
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
