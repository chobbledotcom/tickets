import { assert, assertStringIncludes } from "@std/assert";
import { beforeAll, describe, it } from "@std/testing/bdd";
import {
  adminUserNewPage,
  adminUsersPage,
  type DisplayUser,
  UserAgentsPanel,
} from "#features/users/templates.tsx";
import {
  setupAdminPageTest,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import type { LogisticsAgent } from "#types";

const AGENTS: LogisticsAgent[] = [
  { id: 1, name: "Van 1" },
  { id: 2, name: "Van 2" },
];

/** The agent-user fixture used by both "shows assigned agent names" and
 *  "shows a placeholder when no agents" tests — only `agentNames` varies. */
const agentUser = (agentNames: string[]): DisplayUser => ({
  activated: true,
  adminLevel: "agent",
  agentNames,
  id: 4,
  inviteExpired: false,
  username: "driver",
});

const newUserPage = (agents: LogisticsAgent[] | null): string =>
  withOwnerRole(() => adminUserNewPage(agents));

describe("adminUserNewPage agent selector", () => {
  beforeAll(setupAdminPageTest);

  it("renders the agent checkboxes when agents exist", () => {
    const html = newUserPage(AGENTS);
    expectIncludesAll(html, [
      "<legend>Assigned logistics agents</legend>",
      'name="agentIds"',
      "Van 1",
      'value="2"',
      "Delivery agent",
      'action="/admin/users"',
      '<a class="active" href="/admin/users/new">',
    ]);
  });

  it("renders the agent checkboxes for a single agent", () => {
    const html = newUserPage([{ id: 1, name: "Van 1" }]);
    expectIncludesAll(html, ['name="agentIds"', "Van 1"]);
  });

  it("omits the selector when there are no agents", () => {
    const html = newUserPage([]);
    assert(!html.includes("Assigned logistics agents"));
  });
});

describe("UserAgentsPanel", () => {
  beforeAll(setupAdminPageTest);

  // The user whose agent assignments the page edits (distinct from the
  // agentUser factory above, which builds display-row fixtures).
  const editedUser: DisplayUser = {
    activated: true,
    adminLevel: "agent",
    id: 7,
    inviteExpired: false,
    username: "driver",
  };

  it("pre-checks the agents already assigned", () => {
    const html = String(
      UserAgentsPanel({
        action: "/admin/users/7/agents",
        agents: AGENTS,
        selectedIds: new Set([2]),
        user: editedUser,
      }),
    );
    expectIncludesAll(html, [
      "Assigned agents for driver",
      'action="/admin/users/7/agents"',
      // Van 2 (id 2) is checked, Van 1 (id 1) is not.
      'checked name="agentIds" type="checkbox" value="2"',
      'name="agentIds" type="checkbox" value="1"',
    ]);
    assert(!html.includes('checked name="agentIds" type="checkbox" value="1"'));
  });

  it("prompts to add agents when none exist", () => {
    const html = String(
      UserAgentsPanel({
        action: "/admin/users/7/agents",
        agents: [],
        selectedIds: new Set(),
        user: editedUser,
      }),
    );
    expectIncludesAll(html, [
      "No logistics agents exist yet",
      // The link and its leading space stay glued to the sentence that offers it.
      'Add some under <a href="/admin/logistics">Logistics</a>.',
    ]);
  });
});

describe("adminUsersPage agent rows", () => {
  beforeAll(setupAdminPageTest);

  it("shows assigned agent names and links to the manage page for agent users", () => {
    const users: DisplayUser[] = [agentUser(["Van 1", "Van 2"])];
    const html = withOwnerRole(() => adminUsersPage(users, { inviteLink: "" }));
    expectIncludesAll(html, [
      "Van 1, Van 2",
      // The edit-agents link moved to the per-user manage page.
      '<a href="/admin/users/4">driver</a>',
    ]);
    assert(!html.includes('href="/admin/users/4/agents"'));
  });

  it("shows a placeholder when an agent user has no agents", () => {
    const users: DisplayUser[] = [agentUser([])];
    const html = withOwnerRole(() => adminUsersPage(users, { inviteLink: "" }));
    assertStringIncludes(html, "No agents assigned");
  });
});
