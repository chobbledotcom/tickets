/**
 * Warehouse QR scanner page (`/admin/stock/scanner`) and authenticated scan
 * redirect routes (`/admin/stock/scan/i/:token`, `/admin/stock/scan/l/:token`).
 * Accessible to `DOOR_ADMIN_LEVELS` (`owner`, `manager`, `scanner`).
 */

import { settingsRead } from "#db/settings/read.ts";
import { findStockIdByScanToken } from "#db/stock/scan.ts";
import {
  defineAdminRoutes,
  destinationRoutes,
  type RouteTable,
} from "#routes/admin/route-tables.ts";
import {
  htmlResponse,
  notFoundResponse,
  redirectResponse,
} from "#routes/response.ts";
import { pageGuardAt } from "#routes/route-gates.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import { type AdminDestinationId, adminPath } from "#shared/admin-surface.ts";
import { StockScanTokenSchema } from "#shared/stock/primitives.ts";
import {
  STOCK_TARGETS,
  type StockTargetKind,
  stockCompactScanCode,
} from "#shared/stock/targets.ts";
import { parseOrNull } from "#shared/validation/parse.ts";
import { stockScannerPage } from "#templates/admin/stock/scanner.tsx";
import { type AdminSession, isStaffRole } from "#types";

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

const warehousePath = (route: string): string => {
  const path = route.slice(route.indexOf(" ") + 1);
  return path.endsWith("/:tab") ? path.slice(0, -"/:tab".length) : path;
};

/** Refuse every warehouse route with 404 while Warehouse is off. Run the
 *  route's role gate first so outsiders keep 403 or login redirects. */
export const warehouseRoutes = (routes: RouteTable): RouteTable =>
  Object.fromEntries(
    Object.entries(routes).map(([route, handler]) => {
      const guard = pageGuardAt(warehousePath(route));
      const guarded: RouteHandlerFn = (request, params) =>
        settingsRead.features.warehouse
          ? handler(request, params)
          : guard(request, () => notFoundResponse());
      return [route, guarded];
    }),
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
      if (isStaffRole(session.adminLevel)) {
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
