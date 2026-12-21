/**
 * Admin logistics settings page templates.
 *
 * The logistics page is owner-only. It provides logistics-agent management (a
 * simple id + name list with add / edit / remove). Logistics listings surface
 * start and end agent selectors on their attendees.
 *
 * The list and create pages go through {@link defineRecordPages}, and the
 * delete page through {@link recordDeletePage}. The agents article frames
 * the table. The edit form is a panel in the logistics-agent entity page.
 */

import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { getFlash, getFlashFormId } from "#shared/flash-context.ts";
import type { FormParams } from "#shared/form-data.ts";
import type { FormRenderValuesFor } from "#shared/forms/definition.ts";
import { flashNotice } from "#shared/forms/flash.tsx";
import { entityToFieldValues } from "#shared/forms/values.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { LOGISTICS_AGENT_FIELDS } from "#shared/records/logistics-agent-fields.ts";
import {
  LOGISTICS_RUN_SHEET_PATH,
  type LogisticsTab,
} from "#shared/settings/pages.ts";
import { recordEditPanel } from "#templates/admin/admin-page.tsx";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { recordDeletePage, recordName } from "#templates/admin/delete-page.tsx";
import { fieldTableColumns } from "#templates/admin/field-columns.tsx";
import { catalogParagraph } from "#templates/admin/resource-pages.tsx";
import {
  type LogisticsRunSheetState,
  LogisticsRunSheetTemplateForm,
} from "#templates/admin/settings/logistics-run-sheet.tsx";
import {
  SettingsTabStrip,
  settingsPage,
} from "#templates/admin/settings/page-shell.tsx";
import { AdminFieldset } from "#templates/components/admin-fieldset.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import {
  CheckboxFieldset,
  CheckboxLabel,
} from "#templates/components/aggregate-sections.tsx";
import { ErrorAlert } from "#templates/components/error.tsx";
import { ProseArticle } from "#templates/components/prose-article.tsx";
import { ProseHeading } from "#templates/components/prose-heading.tsx";
import { renderListPartTable } from "#templates/components/table.tsx";
import { getLogisticsAgentForm } from "#templates/fields/admin.ts";
import type { AdminLevel, AdminSession, LogisticsAgent, Theme } from "#types";

/** The agents article around the list. */
const agentsArticle = (section: Child): JSX.Element => (
  <ProseArticle
    heading={<h2>{t("logistics.agents_heading")}</h2>}
    prose={<p>{t("logistics.agents_hint")}</p>}
  >
    {section}
  </ProseArticle>
);

/** Logistics agent create/edit form values. */
export const logisticsAgentToFieldValues = (
  agent?: LogisticsAgent,
): Record<string, string | number | null> =>
  entityToFieldValues(agent, getLogisticsAgentForm().fields, {});

/** A user that can be assigned to drive a logistics agent. */
export interface AgentUserOption {
  adminLevel: AdminLevel;
  id: number;
  username: string;
}

/* jscpd:ignore-start -- CheckboxFieldset wrapper matching AgentSelector in users.tsx */
type AgentUsersSelectorProps = {
  users: AgentUserOption[];
  selected: ReadonlySet<number>;
};

/** Checkbox list for picking which users drive this logistics agent. Any user
 * class can be assigned. */
const AgentUsersSelector = ({
  users,
  selected,
}: AgentUsersSelectorProps): JSX.Element => (
  <CheckboxFieldset
    className="checkboxes admin-form-section"
    hint={t("logistics.assigned_users_hint")}
    legend={t("logistics.assigned_users")}
  >
    {/* jscpd:ignore-end */}
    {users.length === 0 ? (
      <p>
        <em>{t("logistics.no_users_to_assign")}</em>
      </p>
    ) : (
      users.map((user) => (
        <CheckboxLabel
          checked={selected.has(user.id) || undefined}
          label={` ${user.username} (${user.adminLevel})`}
          name="userIds"
          value={String(user.id)}
        />
      ))
    )}
  </CheckboxFieldset>
);

export type LogisticsAgentCreateError = {
  error: string;
  values: FormParams;
};

/** The logistics settings content: the agent list and its create form. */
export const LogisticsAgentsPanel = ({
  agents,
  createError,
}: {
  agents: LogisticsAgent[];
  createError?: LogisticsAgentCreateError | undefined;
}): JSX.Element => {
  const writable = !isReadOnly();
  const pageFlash =
    getFlashFormId() === undefined ? flashNotice(getFlash()) : null;
  return agentsArticle(
    <>
      {pageFlash}
      {createError === undefined ? null : (
        <ErrorAlert>{createError.error}</ErrorAlert>
      )}
      {writable ? (
        <AdminSaveForm
          action="/admin/logistics"
          id="logistics-agent-create"
          legend={t("logistics.add.heading")}
          submitIcon="plus"
          submitLabel={t("logistics.add.submit")}
        >
          <Raw
            html={getLogisticsAgentForm().render(
              createError?.values.toRenderValues(),
            )}
          />
        </AdminSaveForm>
      ) : null}
      {agents.length === 0
        ? catalogParagraph("logistics.no_agents_yet")
        : renderListPartTable(
            fieldTableColumns(LOGISTICS_AGENT_FIELDS, (agent) =>
              adminPath("logisticsAgent", { id: agent.id }),
            ),
            agents,
            undefined,
            undefined,
          )}
    </>,
  );
};

export const logisticsAgentDeletePage = recordDeletePage<LogisticsAgent>(
  "logisticsDelete",
  { name: recordName },
);

const LOGISTICS_TABS: readonly (readonly [LogisticsTab, string, string])[] = [
  ["agents", "/admin/logistics", "logistics.tab_agents"],
  ["run-sheet", LOGISTICS_RUN_SHEET_PATH, "logistics.tab_run_sheet"],
];

const logisticsTabBody = (tab: LogisticsTab, content: Child): JSX.Element => (
  <>
    <ProseHeading heading={t("terms.logistics")} />
    <SettingsTabStrip active={tab} tabs={LOGISTICS_TABS} />
    {content}
  </>
);

/** The Logistics page on its Agents tab. */
export const adminLogisticsAgentsPage = (
  session: AdminSession,
  agents: LogisticsAgent[],
  createError?: LogisticsAgentCreateError,
): string =>
  renderAdminPageSpec({
    body: logisticsTabBody(
      "agents",
      <LogisticsAgentsPanel agents={agents} createError={createError} />,
    ),
    guide: true,
    route: "logistics",
    session,
    title: t("terms.logistics"),
  });

/** The Logistics page on its Run sheet template tab. */
export const adminLogisticsRunSheetPage = (
  session: AdminSession,
  theme: Theme,
  state: LogisticsRunSheetState,
): string =>
  settingsPage(t("terms.logistics"), "logistics")(session, theme)(
    logisticsTabBody("run-sheet", LogisticsRunSheetTemplateForm(state)),
  );

type LogisticsAgentRenderValues = FormRenderValuesFor<
  ReturnType<typeof getLogisticsAgentForm>["fields"]
>;

/** The entity page's Edit tab, including the users assigned to drive it. */
export const LogisticsAgentEditPanel = ({
  agent,
  error,
  selectedUserIds,
  users,
  values,
}: {
  agent: LogisticsAgent;
  error?: string;
  selectedUserIds: ReadonlySet<number>;
  users: AgentUserOption[];
  values?: LogisticsAgentRenderValues;
}): JSX.Element =>
  recordEditPanel("logisticsEdit", t("common.save_changes"), {
    layout: "sections",
  })(
    agent.id,
    error,
    <>
      <AdminFieldset legend={t("logistics.agent_details")}>
        <Raw
          html={getLogisticsAgentForm().render(
            values ?? logisticsAgentToFieldValues(agent),
          )}
        />
      </AdminFieldset>
      <AgentUsersSelector selected={selectedUserIds} users={users} />
    </>,
  );
