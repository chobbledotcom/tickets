/**
 * The owner-only read view of the external sources directory.
 *
 * The directory is written through the admin API. This page shows what the
 * database holds, so an operator can check it without any other tool.
 */

import { externalSourceDirectory } from "#db/external-sources/queries.ts";
import { settingsRead } from "#db/settings/read.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import { authResponsePage, pageGuardFor } from "#routes/auth.ts";
import { htmlResponse, notFoundResponse } from "#routes/response.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { adminDestinationAt, adminPattern } from "#shared/admin-surface.ts";
import { adminExternalSourcesPage } from "#templates/admin/settings/external-sources.tsx";

const LIST_PATH = adminPattern("externalSources");

const handleExternalSourcesGet: TypedRouteHandler<"GET /admin/external-sources"> =
  authResponsePage(pageGuardFor(adminDestinationAt(LIST_PATH)))(
    async (session, _request, flash) =>
      settingsRead.features.externalSources
        ? htmlResponse(
            adminExternalSourcesPage(
              session,
              await externalSourceDirectory(),
              flash.error,
              flash.success,
            ),
          )
        : notFoundResponse(),
  );

export const adminHandlers = defineAdminRoutes({
  "GET /admin/external-sources": handleExternalSourcesGet,
});
