/**
 * The logistics-agent entity page: an owner-only Edit / Actions surface under
 * /admin/logistics/:id. The edit panel loads eligible users and current links
 * only when its tab is opened.
 */

import { choicePart } from "#db/choice-part.ts";
import { combinePageParts, readPart } from "#db/fill-together.ts";
import { agentUsers } from "#db/user-agents.ts";
import {
  decryptAdminLevel,
  decryptUsername,
  type UserDisplayFields,
  userDisplayFieldsPart,
} from "#db/users.ts";
import type { EditEntityPage } from "#routes/admin/entity-write-tab.ts";
import { recordEditPage } from "#routes/admin/record-edit-page.ts";
import { logisticsAgentRecord } from "#shared/records/logistics-agents.ts";
import {
  type AgentUserOption,
  LogisticsAgentEditPanel,
} from "#templates/admin/settings/logistics.tsx";
import { isDeliveryRole, type LogisticsAgent } from "#types";

/** Users that can drive a logistics agent, decrypted as assignable options. */
const driverOptions = async ({
  users,
}: {
  users: UserDisplayFields[];
}): Promise<AgentUserOption[]> => {
  const options = await Promise.all(
    users.map(async (user) => ({
      adminLevel: await decryptAdminLevel(user),
      id: user.id,
      username: await decryptUsername(user),
    })),
  );
  return options.filter((option) => isDeliveryRole(option.adminLevel));
};

const driverOptionsPart = () =>
  combinePageParts({ users: userDisplayFieldsPart() }, driverOptions);

export const loadAgentUserOptions = () => readPart(driverOptionsPart());

/** The tabbed logistics-agent page. */
export const logisticsAgentPage: EditEntityPage<LogisticsAgent> =
  recordEditPage(logisticsAgentRecord, {
    edit: async (agent, _ctx, rejected) => {
      const { options: users, selected: selectedIds } = await readPart(
        choicePart({
          options: driverOptionsPart(),
          selected:
            rejected?.form.getNumberArray("userIds") ??
            agentUsers.idsPart(agent.id),
        }),
      );
      return LogisticsAgentEditPanel({
        agent,
        selectedUserIds: new Set(selectedIds),
        users,
        ...(rejected
          ? {
              error: rejected.error,
              values: rejected.form.toRenderValues(),
            }
          : {}),
      });
    },
    editSlug: "",
    navRoute: "logisticsAgent",
  });
