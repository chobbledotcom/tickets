/**
 * Admin logistics settings + logistics-agent management — owner only.
 *
 * The logistics page (`/admin/logistics`) carries the agent list. The agent
 * record owns the writes and the deletion references. An edit also assigns
 * the agent's users, in the same transaction as the row.
 */

import { agentUsers } from "#db/user-agents.ts";
import { defineAdminRoutes, recordRoutes } from "#routes/admin/route-tables.ts";
import { htmlResponse, redirectResponse } from "#routes/response.ts";
import { pageGuardRun } from "#routes/route-gates.ts";
import { settingsThemeHref } from "#shared/admin-surface/settings-groups.ts";
import { adminPath } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import { LOGISTICS_AGENT_FIELDS } from "#shared/records/logistics-agent-fields.ts";
import { logisticsAgentRecord } from "#shared/records/logistics-agents.ts";
import { formInput } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { selectedIdsFromForm } from "#shared/selected-ids.ts";
import { logisticsAgentDeletePage } from "#templates/admin/logistics.tsx";
import { adminSettingsThemePage } from "#templates/admin/settings-theme.tsx";
import { getLogisticsAgentForm } from "#templates/fields/admin.ts";
import {
  loadAgentUserOptions,
  logisticsAgentPage,
} from "./logistics-agent-page.tsx";
import {
  getAdvancedSettingsPageState,
  getSettingsPageState,
} from "./settings-page.ts";

/** The chosen `userIds` reduced to ids that are real delivery-eligible users,
 * so a crafted form cannot link an editor (or unknown id) as a driver. */
const parseAssignedUserIds = async (form: FormParams): Promise<number[]> =>
  selectedIdsFromForm(form, "userIds", await loadAgentUserOptions());

const pages = recordPages(logisticsAgentRecord, {
  deleteSuccessPath: settingsThemeHref("bookings"),
  // Only an edit assigns users, so a crafted create form cannot.
  editPlan: async (form) => {
    const userIds = await parseAssignedUserIds(form);
    return { persist: (tx, id) => agentUsers.setIdsTx(tx, id, userIds) };
  },
  form: getLogisticsAgentForm(),
  renderCreateError: async (session, form, error) => {
    const [settings, advanced, agents] = await Promise.all([
      getSettingsPageState(),
      getAdvancedSettingsPageState("", ""),
      logisticsAgentRecord.getAll(),
    ]);
    return htmlResponse(
      adminSettingsThemePage(session, "bookings", {
        advanced,
        logisticsAgents: agents,
        logisticsCreateError: { error, values: form },
        settings,
      }),
      400,
    );
  },
  renderDelete: logisticsAgentDeletePage,
  renderEditError: logisticsAgentPage.renderEditError,
  savePath: () => settingsThemeHref("bookings"),
  toInput: formInput(LOGISTICS_AGENT_FIELDS),
  updateSavePath: (id) => adminPath("logisticsAgent", { id }),
});

/** The old agent list now lives on the Bookings settings page. */
const logisticsListRedirect = (request: Request): Promise<Response> =>
  pageGuardRun("/admin/logistics", request, () =>
    Promise.resolve(redirectResponse(settingsThemeHref("bookings"))),
  );

/** Logistics settings + agent routes. */
export const adminHandlers = defineAdminRoutes({
  ...recordRoutes(logisticsAgentRecord, pages, logisticsAgentPage),
  "GET /admin/logistics": logisticsListRedirect,
});
