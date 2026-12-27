/**
 * The owner-only read view of the external sources directory.
 *
 * The directory is written through the admin API. This page shows what the
 * database holds, so an operator can check it without any other tool.
 */

import { externalSourceDirectory } from "#db/external-sources/queries.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { authPageAt, featureRoutes } from "#features/route-gates.ts";
import { adminPattern } from "#shared/admin-surface.ts";
import { adminExternalSourcesPage } from "#templates/admin/settings/external-sources.tsx";

const LIST_PATH = adminPattern("externalSources");

const handleExternalSourcesGet = authPageAt(LIST_PATH)(
  async (session, _request, flash) =>
    adminExternalSourcesPage(
      session,
      await externalSourceDirectory(),
      flash.error,
      flash.success,
    ),
);

const externalSourceRoutes = defineAdminRoutes({
  "GET /admin/external-sources": handleExternalSourcesGet,
});

export const adminHandlers = featureRoutes(
  "externalSources",
  externalSourceRoutes,
);
