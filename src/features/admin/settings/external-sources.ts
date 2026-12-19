/**
 * The owner-only read view of the external sources directory.
 *
 * The directory is written through the admin API. This page shows what the
 * database holds, so an operator can check it without any other tool.
 */

import { externalSourceDirectory } from "#db/external-sources/queries.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import { authPageAt } from "#routes/route-gates.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { adminPattern } from "#shared/admin-surface.ts";
import { adminExternalSourcesPage } from "#templates/admin/settings/external-sources.tsx";

const LIST_PATH = adminPattern("externalSources");

const handleExternalSourcesGet: TypedRouteHandler<"GET /admin/external-sources"> =
  authPageAt(LIST_PATH)(async (session, _request, flash) =>
    adminExternalSourcesPage(
      session,
      await externalSourceDirectory(),
      flash.error,
      flash.success,
    ),
  );

export const adminHandlers = defineAdminRoutes({
  "GET /admin/external-sources": handleExternalSourcesGet,
});
