/**
 * Warehouse QR scanner page (`/admin/stock/scanner`) and authenticated scan
 * redirect routes (`/admin/stock/scan/i/:token`, `/admin/stock/scan/l/:token`).
 * Accessible to `DOOR_ADMIN_LEVELS` (`owner`, `manager`, `scanner`).
 */

import { settingsRead } from "#db/settings/read.ts";
import { findStockIdByScanToken } from "#db/stock/scan.ts";
import { isStaffSession } from "#routes/admin/api-stock-scanner.ts";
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
import { type AdminDestinationId, adminPath } from "#shared/admin-surface.ts";
import { stockCompactScanCode } from "#shared/stock/labels-and-scans.ts";
import { StockScanTokenSchema } from "#shared/stock/primitives.ts";
import { STOCK_TARGETS, type StockTargetKind } from "#shared/stock/targets.ts";
import { parseOrNull } from "#shared/validation/parse.ts";
import { stockScannerPage } from "#templates/admin/stock/scanner.tsx";
import type { AdminSession } from "#types";

/** Guard a warehouse admin page, answering 404 when warehouse is off. */
export const warehousePageGuard =
  <Params = Record<string, never>>(
    route: AdminDestinationId,
    render: (
      request: Request,
      session: AdminSession,
      params: Params,
    ) => Response | Promise<Response>,
  ) =>
  (request: Request, params: Params): Promise<Response> =>
    pageGuardAt(route)(request, (session) =>
      settingsRead.features.warehouse
        ? render(request, session, params)
        : notFoundResponse(),
    );

const handleStockScannerGet = warehousePageGuard(
  "stockScanner",
  (request, session) =>
    htmlResponse(
      stockScannerPage({
        initialQuery: new URL(request.url).searchParams.get("q") ?? "",
        session,
      }),
    ),
);

const scanRedirectHandler = (
  kind: StockTargetKind,
  route: "stockScanItem" | "stockScanLocation",
) =>
  warehousePageGuard<{ readonly token: string }>(
    route,
    async (_request, session, params) => {
      const token = parseOrNull(StockScanTokenSchema, params.token);
      if (token === null) return notFoundResponse();
      const id = await findStockIdByScanToken(kind, token);
      if (id === null) return notFoundResponse();
      if (isStaffSession(session)) {
        return redirectResponse(`${STOCK_TARGETS[kind].basePath}/${id}`);
      }
      const q = encodeURIComponent(stockCompactScanCode(kind, token));
      return redirectResponse(`${adminPath("stockScanner", {})}?q=${q}`);
    },
  );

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
