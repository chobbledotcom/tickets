/**
 * Admin QR label sheet route for warehouse stock items and locations.
 */

import { loadStockLabelsForParams } from "#db/stock/labels.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import { htmlResponse, notFoundResponse } from "#routes/response.ts";
import { guardedDestinationRoutes } from "#routes/route-gates.ts";
import { getSearchParams } from "#routes/url.ts";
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

export const adminHandlers = defineAdminRoutes(
  guardedDestinationRoutes({
    stockLabels: {
      get: ({ responsePage }) =>
        responsePage(async (session, request) => {
          const params = getSearchParams(request);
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
        }),
    },
  }),
);
