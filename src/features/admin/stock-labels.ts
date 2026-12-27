/**
 * Admin QR label sheet route for warehouse stock items and locations.
 */

import { loadStockLabelsForParams } from "#db/stock/labels.ts";
import {
  defineAdminRoutes,
  destinationRoutes,
} from "#features/admin/route-tables.ts";
import { htmlResponse, notFoundResponse } from "#features/response.ts";
import { featureRoutes, pageGuardRun } from "#features/route-gates.ts";
import {
  DEFAULT_LABEL_PRESET,
  STOCK_LABEL_PRESETS,
  type StockLabelPage,
} from "#shared/stock/labels-and-scans.ts";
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
  pageGuardRun("stockLabels", request, async (session) => {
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

const stockLabelRoutes = defineAdminRoutes({
  ...destinationRoutes({
    stockLabels: { get: handleStockLabelsGet },
  }),
});

export const adminHandlers = featureRoutes("warehouse", stockLabelRoutes);
