import {
  defineAdminRoutes,
  entityTabHandler,
  entityTabRoutes,
} from "#features/admin/route-tables.ts";
import type { TypedRouteHandler } from "#features/router.ts";
import { fieldById, requiredMapValue } from "#fp";

/**
 * Admin user management routes - owner only
 */

import { unwrapKeyWithToken, wrapKeyWithToken } from "#crypto/keys.ts";
import type { WrappedKey } from "#crypto/sealed.ts";
import { generateSecureToken } from "#crypto/utils.ts";
import { logActivity } from "#db/activity-log.ts";
import {
  combinePageParts,
  type PagePart,
  readPart,
  whenPart,
} from "#db/fill-together.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { userAgents } from "#db/user-agents.ts";
import {
  allUsersPart,
  createInvitedUser,
  decryptAdminLevel,
  decryptUsername,
  deleteUser,
  hashInviteCode,
  isInviteExpired,
  isUsernameTaken,
  userByIdPart,
} from "#db/users.ts";
import { panelPart } from "#features/admin/entity-page-load.ts";
import {
  defineEntityPage,
  deleteActionTab,
  type EntityPage,
  overviewTab,
  summarySection,
  type TabDef,
} from "#features/admin/entity-pages.ts";
import { writeFormTab } from "#features/admin/entity-write-tab.ts";
import type { AuthSession } from "#features/auth.ts";
import { entityFormById } from "#features/entity.ts";
import {
  logisticsAgents,
  logisticsAgentsPart,
} from "#features/logistics/agents-db.ts";
import { adminRedirect, htmlResponse, redirect } from "#features/response.ts";
import { formPolicyAt } from "#features/route-gates.ts";
import { getSearchParam } from "#features/url.ts";
import { t } from "#i18n";
import { adminPattern } from "#shared/admin-surface.ts";
import { createAuthedFormRoute } from "#shared/app-forms.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { getFlash } from "#shared/flash-context.ts";
import type { FormParams } from "#shared/form-data.ts";
import { nowMs } from "#shared/now.ts";
import { defineRecord, type RecordShapeOf } from "#shared/rest/record.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { selectedIdsFromForm } from "#shared/selected-ids.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { flashProps } from "#templates/admin/admin-page-spec.tsx";
import {
  getInviteUserForm,
  type InviteUserFormValues,
} from "#templates/fields/admin.ts";
import type { LogisticsAgent, User } from "#types";
import {
  adminUserDeletePage,
  adminUserNewPage,
  adminUsersPage,
  agentNamesDisplay,
  type DisplayUser,
  UserAgentsPanel,
  userStatus,
} from "./templates.tsx";

/** Invite link expiry: 7 days */
const INVITE_EXPIRY_MS = 7 * DAY_MS;

/** The logistics agents an owner can assign — only when logistics is enabled. */
const loadAssignableAgents = (): Promise<LogisticsAgent[]> =>
  settingsRead.features.logistics
    ? logisticsAgents.getAll()
    : Promise.resolve([]);

/** Wrap the shared DATA_KEY under a new invitee's single-use invite code for the
 * keyed roles (owner/manager/agent). Returns an error Response when the inviting
 * owner's session somehow lacks its own key, so editors (which skip this) never
 * pay that check. */
const wrapInviteDataKey = async (
  session: AuthSession,
  inviteCode: string,
): Promise<WrappedKey | Response> => {
  if (!session.wrappedDataKey) {
    return adminRedirect("userNew", {}, t("error.session_lacks_key"), false);
  }
  const dataKey = await unwrapKeyWithToken(
    session.wrappedDataKey,
    session.token,
  );
  return wrapKeyWithToken(dataKey, inviteCode);
};

/** Resolve the chosen `agentIds` from a form down to the ids that are real
 * logistics agents, dropping anything unknown. */
const parseAssignedAgentIds = (
  form: FormParams,
  agents: LogisticsAgent[],
): number[] => selectedIdsFromForm(form, "agentIds", agents);

/** Persist a user's logistics-agent links from a submitted form. Only ids
 * that are real assignable agents survive. */
const saveAgentSelection = async (
  userId: number,
  form: FormParams,
): Promise<void> => {
  const agentIds = parseAssignedAgentIds(form, await loadAssignableAgents());
  await userAgents.setIds(userId, agentIds);
};

const toDisplayUser = async (user: User): Promise<DisplayUser> => {
  // A user is activated once they have set a password (buildUserInsert stores a
  // literal empty string until then). This is the universal activation signal.
  // It holds for keyed roles (owner/manager/agent, who also gain a data key)
  // and for the keyless editor (who never gets one). Status does not hinge on
  // the data key the editor deliberately lacks.
  const activated = user.passwordHash !== "";
  return {
    activated,
    adminLevel: await decryptAdminLevel(user),
    id: user.id,
    // Only un-activated invites can expire.
    inviteExpired: activated ? false : await isInviteExpired(user),
    username: await decryptUsername(user),
  };
};

const withDriverAgents = <Users, Assignments, Result>(
  usersPart: PagePart<Users>,
  assignmentsPart: () => PagePart<Assignments>,
  emptyAssignments: Assignments,
  project: (
    users: Users,
    agents: LogisticsAgent[],
    assignments: Assignments,
  ) => Promise<Result>,
) =>
  combinePageParts(
    {
      agents: assignableAgentsPart(),
      assignments: whenPart(
        settingsRead.features.logistics,
        assignmentsPart,
        emptyAssignments,
      ),
      users: usersPart,
    },
    ({ agents, assignments, users }) => project(users, agents, assignments),
  );

/** Only drivers need assignment names. The Agents tab reuses both reads. */
const allDisplayUsersPart = () =>
  withDriverAgents(
    allUsersPart(),
    () => userAgents.idsByKeyPart(from(tables.users).values((user) => user.id)),
    new Map<number, number[]>(),
    async (rows, agents, assignments): Promise<DisplayUser[]> => {
      const users = await Promise.all(rows.map(toDisplayUser));
      if (!settingsRead.features.logistics) return users;
      const names = fieldById("name")(agents);
      return users.map((user) => {
        if (user.adminLevel !== "agent") return user;
        const ids = assignments.get(user.id) ?? [];
        return {
          ...user,
          agentNames: ids.map((id) => requiredMapValue(names, id)),
        };
      });
    },
  );

const loadDisplayUsers = () => readPart(allDisplayUsersPart());

/** Render users page with an error message and return an HTML response */
const usersErrorResponse = async (
  session: AuthSession,
  error: string,
  status: number,
): Promise<Response> =>
  htmlResponse(
    adminUsersPage(await loadDisplayUsers(), session, {
      error,
      inviteLink: "",
    }),
    status,
  );

/** Flash notices carried onto the users page. */
const userPageOpts = (): { error?: string; success?: string } => {
  const flash = getFlash();
  return flashProps(flash.error, flash.success);
};

const assignableAgentsPart = () =>
  whenPart(settingsRead.features.logistics, logisticsAgentsPart, []);

/** One user with decrypted fields and (for drivers) assigned agent names. */
const displayUserPart = (id: number) =>
  withDriverAgents(
    userByIdPart(id),
    () => userAgents.idsPart(id),
    [] as number[],
    async (user, agents, assignments) => {
      if (!user) return null;
      const display = await toDisplayUser(user);
      if (display.adminLevel !== "agent" || !settingsRead.features.logistics) {
        return display;
      }
      const names = fieldById("name")(agents);
      return {
        ...display,
        agentNames: assignments.map((agentId) =>
          requiredMapValue(names, agentId),
        ),
      };
    },
  );

const userOverviewTab: TabDef<DisplayUser> = overviewTab([
  summarySection((user) =>
    Promise.resolve([
      { labelKey: "users.col.role", value: user.adminLevel },
      { labelKey: "common.status", value: userStatus(user) },
      ...(user.adminLevel === "agent"
        ? [
            {
              labelKey: "users.agents.legend",
              value: agentNamesDisplay(user),
            },
          ]
        : []),
    ]),
  ),
]);

const userActionsTab: TabDef<DisplayUser> = {
  ...deleteActionTab("users.delete.submit", "userDelete"),
  visible: (user, session) => user.id !== session.userId,
};

/** The owner-only user management and agent-assignment page. */
const userPage: EntityPage<DisplayUser> = defineEntityPage({
  destination: "user",
  entityPart: displayUserPart,
  tabs: [
    userOverviewTab,
    writeFormTab<DisplayUser>(
      "agents",
      "users.agents.edit_link",
      panelPart(
        (id) =>
          combinePageParts({
            agents: assignableAgentsPart(),
            selectedIds: userAgents.idsPart(id),
          }),
        ({ agents, selectedIds }, user: DisplayUser) =>
          UserAgentsPanel({
            action: userPage.path(user.id, "agents"),
            agents,
            selectedIds: new Set(selectedIds),
            user,
          }),
      ),
      { visible: (user) => user.adminLevel === "agent" },
    ),
    userActionsTab,
  ],
  titleOf: (user) => user.username,
});

/** Handle POST /admin/users - create invited user */
const handleUsersPost = createAuthedFormRoute<InviteUserFormValues>({
  auth: formPolicyAt("/admin/users"),
  form: {
    validate: (form) =>
      getInviteUserForm(settingsRead.features.logistics).validate(form),
  },
  onInvalid: ({ error }) => adminRedirect("userNew", {}, error, false),
  onValid: async ({ values, form, session }) => {
    const { username, adminLevel } = values;

    if (await isUsernameTaken(username)) {
      return adminRedirect("userNew", {}, t("error.username_taken"), false);
    }

    const inviteCode = generateSecureToken();
    const codeHash = await hashInviteCode(inviteCode);
    const expiry = new Date(nowMs() + INVITE_EXPIRY_MS).toISOString();

    // Editors hold no DATA_KEY: their invite carries no handoff, so they
    // self-activate at /join without ever gaining the private key that decrypts
    // attendee PII. Every other role gets the shared DATA_KEY wrapped under
    // their single-use invite code. They self-activate under the
    // password-bound (v2) KEK instead of an admin re-keying them from a
    // stored password hash.
    const inviteWrappedDataKey =
      adminLevel === "editor"
        ? null
        : await wrapInviteDataKey(session, inviteCode);
    if (inviteWrappedDataKey instanceof Response) return inviteWrappedDataKey;

    const user = await createInvitedUser(
      username,
      adminLevel,
      codeHash,
      expiry,
      inviteWrappedDataKey,
    );

    // Agent users carry the logistics agents they drive. The call is ignored
    // for staff.
    if (adminLevel === "agent") {
      await saveAgentSelection(user.id, form);
    }

    const inviteLink = `https://${getEffectiveDomain()}/join/${inviteCode}`;
    await logActivity(`User '${username}' invited as ${adminLevel}`);
    return redirect(
      `${adminPattern("users")}?invite=${encodeURIComponent(inviteLink)}`,
      t("success.user_invited"),
      true,
    );
  },
});

/** Handle POST /admin/users/:id/agents - save an agent user's logistics agents */
const handleUserAgentsPost: TypedRouteHandler<"POST /admin/users/:id/agents"> =
  entityFormById("/admin/users/:id/agents", async (id, session, form) => {
    const user = await userRecord.load(id);
    if (!user) {
      return usersErrorResponse(session, t("error.user_not_found"), 404);
    }
    if (user.adminLevel !== "agent") {
      return usersErrorResponse(session, t("error.not_agent_user"), 400);
    }
    await saveAgentSelection(user.id, form);
    await logActivity(`Agents updated for user '${user.username}'`);
    return adminRedirect("users", {}, t("success.agents_updated"), true);
  });

/** The login name a user's confirmation and record use. */
const usernameOf = (user: DisplayUser): string => user.username;

/** The user record: its display read, its name, and its delete. */
const userRecord = defineRecord<RecordShapeOf<DisplayUser, DisplayUser>>()({
  activityName: "User",
  allPart: allDisplayUsersPart,
  logName: usernameOf,
  nameLabel: "users.name_label",
  nameOf: usernameOf,
  onDelete: deleteUser,
  onePart: displayUserPart,
  surface: { deleteDestination: "userDelete", list: "users" },
});

/** The user page routes, bound from the user record's declaration. */
const pages = recordPages(userRecord, {
  deleteOnNotFound: (_id, session) =>
    usersErrorResponse(session, t("error.user_not_found"), 404),
  deletePreValidate: (id, session) =>
    id === session.userId
      ? usersErrorResponse(session, t("error.cannot_delete_self"), 400)
      : null,
  deleteSuccessMessage: t("success.user_deleted"),
  renderDelete: adminUserDeletePage,
  renderListRequest: (users, session, _success, request) =>
    adminUsersPage(users, session, {
      ...userPageOpts(),
      inviteLink: getSearchParam(request, "invite"),
    }),
  renderNew: async (session, error) => {
    const agents = await loadAssignableAgents();
    return adminUserNewPage(
      session,
      settingsRead.features.logistics ? agents : null,
      error,
    );
  },
});

export const adminHandlers = defineAdminRoutes({
  ...pages,
  ...entityTabRoutes(adminPattern("user"), userPage),
  "GET /admin/users/:id/agents": entityTabHandler(userPage, "id", "agents"),
  "POST /admin/users": handleUsersPost,
  "POST /admin/users/:id/agents": handleUserAgentsPost,
});
