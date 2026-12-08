// effects: pure
/**
 * Admin user management page template
 */

import { t } from "#i18n";
import type { FlashFields } from "#shared/flash-fields.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { recordDeletePage } from "#templates/admin/delete-page.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import {
  CheckboxFieldset,
  ItemCheckboxList,
} from "#templates/components/aggregate-sections.tsx";
import { linkCell } from "#templates/components/link-cell.tsx";
import { NewResourceForm } from "#templates/components/new-resource-form.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { getInviteUserForm } from "#templates/fields/admin.ts";
import type { AdminLevel, AdminSession, LogisticsAgent } from "#types";

/** Displayable user info (decrypted) */
export interface DisplayUser {
  /** True once the user has set a password via /join. For keyed roles this also
   * means they hold a data key; the keyless editor activates without one. */
  activated: boolean;
  adminLevel: AdminLevel;
  /** For agent users: the names of the logistics agents they're assigned to. */
  agentNames?: string[] | undefined;
  id: number;
  inviteExpired: boolean;
  username: string;
}

/** Checkbox list for picking the logistics agents an agent user drives.
 * Submits the chosen ids under the repeated `agent_ids` field. */
type AgentSelectorProps = {
  agents: LogisticsAgent[];
  selected: ReadonlySet<number>;
};

const AgentSelector = ({
  agents,
  selected,
}: AgentSelectorProps): JSX.Element => (
  <CheckboxFieldset
    className="admin-form-section checkboxes"
    hint={t("users.agents.hint")}
    legend={t("users.agents.legend")}
  >
    <ItemCheckboxList checkedIds={selected} items={agents} name="agentIds" />
  </CheckboxFieldset>
);

/** Comma-joined assigned agent names, or the "none assigned" fallback. */
export const agentNamesDisplay = (user: DisplayUser): string =>
  user.agentNames && user.agentNames.length > 0
    ? user.agentNames.join(", ")
    : t("users.agents.none_assigned");

/** Status label for a user */
export const userStatus = (user: DisplayUser): string => {
  // An activated user has joined and set a password; otherwise they are an
  // outstanding invite, which is either still open or expired.
  if (user.activated) return t("users.status.active");
  if (user.inviteExpired) return t("users.status.expired");
  return t("users.status.invited");
};

const usersTable = defineTable<DisplayUser>([
  {
    cell: linkCell(
      (user: DisplayUser) => `/admin/users/${user.id}`,
      (user) => user.username,
    ),
    header: () => t("common.username"),
  },
  {
    cell: (user) => (
      <>
        {user.adminLevel}
        {user.adminLevel === "agent" && (
          <>
            <br />
            <small>{agentNamesDisplay(user)}</small>
          </>
        )}
      </>
    ),
    header: () => t("users.col.role"),
  },
  {
    cell: userStatus,
    header: () => t("common.status"),
  },
]);

/**
 * Admin user management page
 */
export type UsersPageOpts = FlashFields & {
  inviteLink: string;
};

export const adminUsersPage = (
  users: DisplayUser[],
  session: AdminSession,
  opts: UsersPageOpts,
): string =>
  renderAdminPageSpec({
    body: (
      <>
        {opts.inviteLink && (
          <div class="success" role="alert">
            <p>{t("users.invite_link_label")}</p>
            <code>{opts.inviteLink}</code>
            <p>
              <small>{t("users.invite_expires")}</small>
            </p>
          </div>
        )}

        {renderTable(usersTable, users)}
      </>
    ),
    flash: opts,
    guide: true,
    route: "users",
    session,
    title: t("terms.users"),
  });

/**
 * Admin delete user confirmation page
 */
export const adminUserDeletePage = recordDeletePage("userDelete", {
  args: (user: DisplayUser) => ({ level: user.adminLevel }),
  name: (user) => user.username,
});

/**
 * Admin invite user page
 */
export const adminUserNewPage = (
  session: AdminSession,
  agents: LogisticsAgent[],
  error?: string,
): string =>
  renderAdminPageSpec({
    body: (
      <NewResourceForm
        action="/admin/users"
        fieldsHtml={getInviteUserForm().render()}
        submitIcon="user-plus"
        submitLabel={t("users.invite.submit")}
        title={t("users.invite.heading")}
      >
        {agents.length > 0 && (
          <AgentSelector agents={agents} selected={new Set()} />
        )}
      </NewResourceForm>
    ),
    flash: { error },
    route: "userNew",
    session,
    title: t("users.invite.title"),
  });

export interface UserAgentsPanelProps {
  action: string;
  agents: LogisticsAgent[];
  selectedIds: ReadonlySet<number>;
  user: DisplayUser;
}

/** Form panel for choosing which logistics agents an agent user drives. */
export const UserAgentsPanel = ({
  action,
  agents,
  selectedIds,
  user,
}: UserAgentsPanelProps): JSX.Element => (
  <>
    <h2>{t("users.agents.heading", { username: user.username })}</h2>
    {agents.length === 0 ? (
      <p>
        <em>
          {t("users.agents.none_exist")}{" "}
          <a href="/admin/logistics">{t("terms.logistics")}</a>.
        </em>
      </p>
    ) : (
      <AdminSaveForm
        action={action}
        layout="sections"
        submitLabel={t("users.agents.save")}
      >
        <AgentSelector agents={agents} selected={selectedIds} />
      </AdminSaveForm>
    )}
  </>
);
