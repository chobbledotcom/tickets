/**
 * Warehouse QR scanner page (`/admin/stock/scanner`) and authenticated scan
 * redirect routes (`/admin/stock/scan/i/:token`, `/admin/stock/scan/l/:token`).
 * Accessible to `DOOR_ADMIN_LEVELS` (`owner`, `manager`, `scanner`).
 */

import { findStockIdByScanToken } from "#db/stock/scan.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import type { AuthSession, SessionGuard } from "#features/auth/index.ts";
import { notFoundResponse, redirectResponse } from "#features/http/response.ts";
import {
  featureRoutes,
  guardedDestinationRoutes,
} from "#features/http/route-gates.ts";
import { getSearchParam } from "#features/http/url.ts";
import { adminPath } from "#shared/admin-surface/index.ts";
import { StockScanTokenSchema } from "#shared/stock/primitives.ts";
import {
  STOCK_TARGETS,
  type StockTargetKind,
  stockCompactScanCode,
} from "#shared/stock/targets.ts";
import { parseOrNull } from "#shared/validation/parse.ts";
import { isStaffRole } from "#types";
import { stockScannerPage } from "./scanner-templates.tsx";

const scanRedirectHandler =
  (kind: StockTargetKind, pageGuard: SessionGuard<AuthSession>) =>
  (request: Request, params: { readonly token: string }): Promise<Response> =>
    pageGuard(request, async (session) => {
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

const renderStockScanner = (session: AuthSession, request: Request): string =>
  stockScannerPage({
    initialQuery: getSearchParam(request, "q"),
    session,
  });

const stockScannerRoutes = defineAdminRoutes(
  guardedDestinationRoutes({
    stockScanItem: {
      get: ({ pageGuard }) => scanRedirectHandler("stock_item", pageGuard),
    },
    stockScanLocation: {
      get: ({ pageGuard }) => scanRedirectHandler("stock_location", pageGuard),
    },
    stockScanner: {
      get: ({ page }) => page(renderStockScanner),
    },
  }),
);

export const adminHandlers = featureRoutes("warehouse", stockScannerRoutes);
