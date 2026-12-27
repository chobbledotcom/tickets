/** The system-map page: the site's declared state machines, derived from the
 * code that runs them. Owner-only — it is reference material, not a per-role
 * surface, and it explains money-handling rules. */

import { readPage } from "#db/fill-together.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { schemaAnomaliesPart } from "#db/schema-anomaly-scan.ts";
import { settingsRead } from "#db/settings/read.ts";
import { unansweredSumupMoneyPart } from "#db/sumup-recovery.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { authPageAt } from "#features/route-gates.ts";
import { adminSchemaAtlasPage } from "#templates/admin/settings/system-map.tsx";

const handleSchemaAtlasGet = authPageAt("/admin/schema")(async (session) => {
  const { anomalies, unanswered } = await runWithPrimaryReads(() =>
    readPage({
      anomalies: schemaAnomaliesPart(),
      unanswered: unansweredSumupMoneyPart(),
    }),
  );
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
