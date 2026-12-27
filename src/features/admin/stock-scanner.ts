/**
 * Warehouse QR scanner page (`/admin/stock/scanner`) and authenticated scan
 * redirect routes (`/admin/stock/scan/i/:token`, `/admin/stock/scan/l/:token`).
 * Accessible to `DOOR_ADMIN_LEVELS` (`owner`, `manager`, `scanner`).
 */

import { findStockIdByScanToken } from "#db/stock/scan.ts";
import {
  defineAdminRoutes,
  destinationRoutes,
} from "#features/admin/route-tables.ts";
import { notFoundResponse, redirectResponse } from "#features/response.ts";
import {
  authPageAt,
  featureRoutes,
  pageGuardRun,
} from "#features/route-gates.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { StockScanTokenSchema } from "#shared/stock/primitives.ts";
import {
  STOCK_TARGETS,
  type StockTargetKind,
  stockCompactScanCode,
} from "#shared/stock/targets.ts";
import { parseOrNull } from "#shared/validation/parse.ts";
import { stockScannerPage } from "#templates/admin/stock/scanner.tsx";
import { isStaffRole } from "#types";

const handleStockScannerGet = authPageAt("stockScanner")((session, request) =>
  stockScannerPage({
    initialQuery: new URL(request.url).searchParams.get("q") ?? "",
    session,
  }),
);

const scanRedirectHandler =
  (kind: StockTargetKind, route: "stockScanItem" | "stockScanLocation") =>
  (request: Request, params: { readonly token: string }) =>
    pageGuardRun(route, request, async (session) => {
      const token = parseOrNull(StockScanTokenSchema, params.token);
      if (token === null) return notFoundResponse();
      const id = await findStockIdByScanToken(kind, token);
      if (id === null) return notFoundResponse();
      if (isStaffRole(session.adminLevel)) {
        return redirectResponse(`${STOCK_TARGETS[kind].basePath}/${id}`);
      }
      const q = encodeURIComponent(stockCompactScanCode(kind, token));
      return redirectResponse(`${adminPath("stockScanner", {})}?q=${q}`);
    });

const stockScannerRoutes = defineAdminRoutes({
  ...destinationRoutes({
    stockScanItem: {
      get: scanRedirectHandler("stock_item", "stockScanItem"),
    },
    stockScanLocation: {
      get: scanRedirectHandler("stock_location", "stockScanLocation"),
    },
    stockScanner: { get: handleStockScannerGet },
  }),
});

export const adminHandlers = featureRoutes("warehouse", stockScannerRoutes);
