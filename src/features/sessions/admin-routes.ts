import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import type { TypedRouteHandler } from "#features/http/router.ts";

/**
 * Admin session management routes
 */

import { hashSessionToken } from "#crypto/hashing.ts";
import { deleteOtherSessions, getAllSessions } from "#db/sessions.ts";
import { adminRedirect } from "#features/http/response.ts";
import { authPageAt, gatedPostAt } from "#features/http/route-gates.ts";
import { t } from "#i18n";
import { requireRequestSession } from "#shared/session/context.ts";
import { adminSessionsPage } from "./templates.tsx";

/**
 * Handle GET /admin/sessions
 */
const handleAdminSessionsGet: TypedRouteHandler<"GET /admin/sessions"> =
  authPageAt("/admin/sessions")(async () => {
    const sessions = await getAllSessions();
    const tokenHash = await hashSessionToken(requireRequestSession().token);
    return adminSessionsPage(sessions, tokenHash);
  });

/**
 * Handle POST /admin/sessions (log out of all other sessions)
 */
const handleAdminSessionsPost = gatedPostAt("/admin/sessions")(
  async (session) => {
    await deleteOtherSessions(session.token);
    return adminRedirect(
      "sessions",
      {},
      t("success.logged_out_everywhere"),
      true,
    );
  },
);

/** Session management routes */
export const adminHandlers = defineAdminRoutes({
  "GET /admin/sessions": handleAdminSessionsGet,
  "POST /admin/sessions": handleAdminSessionsPost,
});
