/**
 * Admin logistics settings and logistics-agent management — owner only.
 *
 * The Agents tab (`/admin/logistics`) carries the agent list and create form.
 * The Run sheet template tab (`/admin/logistics/run-sheet`) edits the daily
 * template. Both return 404 while the logistics feature is off.
 */

import { settingsRead } from "#db/settings/read.ts";
import { agentUsers } from "#db/user-agents.ts";
import { defineAdminRoutes, recordRoutes } from "#routes/admin/route-tables.ts";
import { applyFlash } from "#routes/csrf.ts";
import { htmlResponse, notFoundResponse } from "#routes/response.ts";
import { pageGuardRun } from "#routes/route-gates.ts";
import { adminPath } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import { LOGISTICS_AGENT_FIELDS } from "#shared/records/logistics-agent-fields.ts";
import { logisticsAgentRecord } from "#shared/records/logistics-agents.ts";
import { formInput } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { selectedIdsFromForm } from "#shared/selected-ids.ts";
import { LOGISTICS_RUN_SHEET_PATH } from "#shared/settings/pages.ts";
import {
  adminLogisticsAgentsPage,
  adminLogisticsRunSheetPage,
  logisticsAgentDeletePage,
} from "#templates/admin/settings/logistics.tsx";
import { getLogisticsAgentForm } from "#templates/fields/admin.ts";
import {
  loadAgentUserOptions,
  logisticsAgentPage,
} from "./logistics-agent-page.tsx";

const LOGISTICS_PATH = "/admin/logistics";

/** The chosen `userIds` reduced to ids that are real delivery-eligible users,
 * so a crafted form cannot link an editor (or unknown id) as a driver. */
const parseAssignedUserIds = async (form: FormParams): Promise<number[]> =>
  selectedIdsFromForm(form, "userIds", await loadAgentUserOptions());

const pages = recordPages(logisticsAgentRecord, {
  deleteSuccessPath: LOGISTICS_PATH,
  // Only an edit assigns users, so a crafted create form cannot.
  editPlan: async (form) => {
    const userIds = await parseAssignedUserIds(form);
    return { persist: (tx, id) => agentUsers.setIdsTx(tx, id, userIds) };
  },
  form: getLogisticsAgentForm(),
  renderCreateError: async (session, form, error, status) =>
    htmlResponse(
      adminLogisticsAgentsPage(session, await logisticsAgentRecord.getAll(), {
        error,
        values: form,
      }),
      status,
    ),
  renderDelete: logisticsAgentDeletePage,
  renderEditError: logisticsAgentPage.renderEditError,
  savePath: () => LOGISTICS_PATH,
  toInput: formInput(LOGISTICS_AGENT_FIELDS),
  updateSavePath: (id) => adminPath("logisticsAgent", { id }),
});

const logisticsTabGet =
  (
    path: string,
    render: (
      session: Parameters<typeof adminLogisticsAgentsPage>[0],
    ) => Promise<string> | string,
  ) =>
  (request: Request): Promise<Response> =>
    pageGuardRun(path, request, async (session) => {
      if (!settingsRead.features.logistics) return notFoundResponse();
      applyFlash(request);
      return htmlResponse(await render(session));
    });

const handleLogisticsAgentsGet = logisticsTabGet(
  LOGISTICS_PATH,
  async (session) =>
    adminLogisticsAgentsPage(session, await logisticsAgentRecord.getAll()),
);

const handleLogisticsRunSheetGet = logisticsTabGet(
  LOGISTICS_RUN_SHEET_PATH,
  (session) =>
    adminLogisticsRunSheetPage(session, settingsRead.theme, {
      logisticsRunSheetBody: settingsRead.logisticsRunSheetBody,
      logisticsRunSheetHeading: settingsRead.logisticsRunSheetHeading,
    }),
);

/** Logistics settings and agent routes. */
export const adminHandlers = defineAdminRoutes({
  ...recordRoutes(logisticsAgentRecord, pages, logisticsAgentPage),
  "GET /admin/logistics": handleLogisticsAgentsGet,
  "GET /admin/logistics/run-sheet": handleLogisticsRunSheetGet,
});
