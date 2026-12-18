/**
 * The owner-only read view of the external sources directory.
 *
 * The directory is written through the admin API. This page shows what the
 * database holds, so an operator can check it without any other tool.
 */

/* jscpd:ignore-start */
import {
  getAllExternalSources,
  listExternalSourceLinks,
} from "#db/external-sources/queries.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import { authPageAt } from "#routes/route-gates.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { adminPattern } from "#shared/admin-surface.ts";
import { isDestinationAllowed } from "#shared/site-features.ts";
import {
  adminExternalSourcesPage,
  type ExternalSourceEntry,
} from "#templates/admin/settings/external-sources.tsx";

/* jscpd:ignore-end */

const LIST_PATH = adminPattern("externalSources");

/** Every source with the links it holds, in the order they were made. */
const loadDirectory = async (): Promise<ExternalSourceEntry[]> => {
  const sources = await getAllExternalSources();
  return Promise.all(
    sources.map(async (source) => ({
      links: await listExternalSourceLinks(source.id, { kind: "all" }),
      source,
    })),
  );
};

const handleExternalSourcesGet: TypedRouteHandler<"GET /admin/external-sources"> =
  authPageAt(LIST_PATH)(async (session, _request, flash) =>
    adminExternalSourcesPage(
      session,
      {
        canEditReviews: isDestinationAllowed("reviewEdit", session.adminLevel),
        entries: await loadDirectory(),
      },
      flash.error,
      flash.success,
    ),
  );

export const adminHandlers = defineAdminRoutes({
  "GET /admin/external-sources": handleExternalSourcesGet,
});
