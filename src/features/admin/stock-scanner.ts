/**
 * Warehouse QR scanner page (`/admin/stock/scanner`) and authenticated scan
 * redirect routes (`/admin/stock/scan/i/:token`, `/admin/stock/scan/l/:token`).
 * Accessible to `DOOR_ADMIN_LEVELS` (`owner`, `manager`, `scanner`).
 */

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

const handleStockScannerGet = (request: Request): Promise<Response> =>
  pageGuardAt("stockScanner")(request, (session) =>
    htmlResponse(
      stockScannerPage({
        initialQuery: new URL(request.url).searchParams.get("q") ?? "",
        session,
      }),
    ),
  );

const scanRedirectHandler =
  (kind: StockTargetKind, route: "stockScanItem" | "stockScanLocation") =>
  (request: Request, params: { readonly token: string }): Promise<Response> =>
    pageGuardAt(route)(request, async (session) => {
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

export const adminHandlers = defineAdminRoutes({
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
