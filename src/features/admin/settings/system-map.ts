/** The system-map page: the site's declared state machines, derived from the
 * code that runs them. Owner-only — it is reference material, not a per-role
 * surface, and it explains money-handling rules. */

import { scanSchemaAnomalies } from "#db/schema-anomaly-scan.ts";
import { settingsRead } from "#db/settings/read.ts";
import { listUnansweredSumupMoney } from "#db/sumup-recovery.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import { authPageAt } from "#routes/route-gates.ts";
import { adminSchemaAtlasPage } from "#templates/admin/settings/system-map.tsx";

const handleSchemaAtlasGet = authPageAt("/admin/schema")(async (session) => {
  const [anomalies, unanswered] = await Promise.all([
    scanSchemaAnomalies(),
    listUnansweredSumupMoney(),
  ]);
  return adminSchemaAtlasPage(
    session,
    settingsRead.theme,
    anomalies,
    unanswered,
  );
});

export const adminHandlers = defineAdminRoutes({
  "GET /admin/schema": handleSchemaAtlasGet,
});
