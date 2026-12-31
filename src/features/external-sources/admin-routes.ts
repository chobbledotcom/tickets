/**
 * The owner-only read view of the external sources directory.
 *
 * The directory is written through the admin API. This page shows what the
 * database holds, so an operator can check it without any other tool.
 */

import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { authPageAt, featureRoutes } from "#features/http/route-gates.ts";
import { adminPattern } from "#shared/admin-surface/index.ts";
import { externalSourceDirectory } from "./db.ts";
import { adminExternalSourcesPage } from "./templates.tsx";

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
