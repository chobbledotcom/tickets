/**
 * Warehouse QR scanner page (`/admin/stock/scanner`) and authenticated scan
 * redirect routes (`/admin/stock/scan/i/:token`, `/admin/stock/scan/l/:token`).
 * Accessible to `DOOR_ADMIN_LEVELS` (`owner`, `manager`, `scanner`).
 */

import { findStockIdByScanToken } from "#db/stock/scan.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import type { AuthSession, SessionGuard } from "#routes/auth.ts";
import { notFoundResponse, redirectResponse } from "#routes/response.ts";
import { guardedDestinationRoutes } from "#routes/route-gates.ts";
import { getSearchParam } from "#routes/url.ts";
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

export const adminHandlers = defineAdminRoutes(
  guardedDestinationRoutes({
    stockScanItem: {
      get: ({ pageGuard }) => scanRedirectHandler("stock_item", pageGuard),
    },
    stockScanLocation: {
      get: ({ pageGuard }) => scanRedirectHandler("stock_location", pageGuard),
    },
    stockScanner: {
      get: ({ page }) =>
        page((session, request) =>
          stockScannerPage({
            initialQuery: getSearchParam(request, "q"),
            session,
          }),
        ),
    },
  }),
);
