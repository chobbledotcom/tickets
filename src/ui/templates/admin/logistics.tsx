/**
 * Admin logistics settings page templates.
 *
 * The logistics page is owner-only. It provides logistics-agent management (a
 * simple id + name list with add / edit / remove). Logistics listings surface
 * start and end agent selectors on their attendees.
 *
 * The list and create pages go through {@link defineRecordPages}, and the
 * delete page through {@link recordDeletePage}. The agents article on the list
 * page frames the table and the inline add form. The edit form is a panel in
 * the logistics-agent entity page.
 */

import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import { adminPath, adminPattern } from "#shared/admin-surface.ts";
import type { FormRenderValuesFor } from "#shared/forms/definition.ts";
import { entityToFieldValues } from "#shared/forms/values.ts";
import { LOGISTICS_AGENT_FIELDS } from "#shared/records/logistics-agent-fields.ts";
import { logisticsAgentRecord } from "#shared/records/logistics-agents.ts";
import { recordEditPanel } from "#templates/admin/admin-page.tsx";
import { recordDeletePage, recordName } from "#templates/admin/delete-page.tsx";
import { fieldTableColumns } from "#templates/admin/field-columns.tsx";
import {
  catalogParagraph,
  defineRecordPages,
  formFields,
} from "#templates/admin/resource-pages.tsx";
import { WritableOnly } from "#templates/admin/writable-only.tsx";
import {
  CheckboxFieldset,
  CheckboxLabel,
  SectionFieldset,
} from "#templates/components/aggregate-sections.tsx";
import { ProseArticle } from "#templates/components/prose-article.tsx";
import { SaveForm } from "#templates/components/save-form.tsx";
import { getLogisticsAgentForm } from "#templates/fields/admin.ts";
import type { AdminLevel, LogisticsAgent } from "#types";

/** The agents article around the list, with the inline add form under it. */
const agentsArticle = (section: Child): JSX.Element => (
  <ProseArticle
    heading={<h2>{t("logistics.agents_heading")}</h2>}
    prose={<p>{t("logistics.agents_hint")}</p>}
  >
    {section}
    <WritableOnly>
      <SaveForm
        action={adminPattern("logistics")}
        submitIcon="plus"
        submitLabel={t("logistics.add_agent")}
      >
        <SectionFieldset
          className="listing-section"
          legend={t("logistics.add_agent")}
        >
          <Raw html={getLogisticsAgentForm().render()} />
        </SectionFieldset>
      </SaveForm>
    </WritableOnly>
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

/** Checkbox list for picking which users drive this logistics agent. Any user
 * class can be assigned; the chosen ids submit under the repeated `user_ids`
 * field. */
/* jscpd:ignore-start -- CheckboxFieldset wrapper matching AgentSelector in users.tsx */
type AgentUsersSelectorProps = {
  users: AgentUserOption[];
  selected: ReadonlySet<number>;
};

const AgentUsersSelector = ({
  users,
  selected,
}: AgentUsersSelectorProps): JSX.Element => (
  <CheckboxFieldset
    className="checkboxes listing-section"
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

export const logisticsAgentPages = defineRecordPages(logisticsAgentRecord, {
  list: {
    columns: fieldTableColumns(LOGISTICS_AGENT_FIELDS, (agent) =>
      adminPath("logisticsAgent", { id: agent.id }),
    ),
    empty: catalogParagraph("logistics.no_agents_yet"),
    frame: agentsArticle,
    guide: true,
  },
  renderFields: formFields(getLogisticsAgentForm),
});

export const logisticsAgentDeletePage = recordDeletePage<LogisticsAgent>(
  "logisticsDelete",
  { name: recordName },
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
  recordEditPanel("logisticsEdit", t("common.save_changes"))(
    agent.id,
    error,
    <>
      <fieldset class="listing-section">
        <legend>{t("logistics.agent_details")}</legend>
        <Raw
          html={getLogisticsAgentForm().render(
            values ?? logisticsAgentToFieldValues(agent),
          )}
        />
      </fieldset>
      <AgentUsersSelector selected={selectedUserIds} users={users} />
    </>,
  );
