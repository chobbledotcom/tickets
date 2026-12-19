import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, beforeEach, describe, it } from "@std/testing/bdd";
import { signCsrfToken } from "#shared/csrf.ts";
import {
  type AgentUserOption,
  LogisticsAgentEditPanel,
  LogisticsAgentsPanel,
  logisticsAgentDeletePage,
} from "#templates/admin/settings/logistics.tsx";
import {
  OWNER_SESSION,
  setupAdminPageTest,
} from "#test-utils/admin-page-test.ts";
import { surfaceCtx } from "#test-utils/admin-surface.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import type { LogisticsAgent } from "#types";

const writableLogistics = surfaceCtx("owner", false, "logistics");
const readOnlyLogistics = surfaceCtx("owner", true, "logistics");

const agent: LogisticsAgent = { id: 7, name: "Van 1" };

const users: AgentUserOption[] = [
  { adminLevel: "agent", id: 1, username: "driver" },
  { adminLevel: "manager", id: 2, username: "boss" },
];

describe("LogisticsAgentEditPanel", () => {
  beforeAll(setupAdminPageTest);

  const renderPanel = (
    selectedUserIds: ReadonlySet<number> = new Set(),
  ): string =>
    String(LogisticsAgentEditPanel({ agent, selectedUserIds, users }));

  it("groups the form into agent-details and assigned-users fieldsets", () => {
    const html = renderPanel();
    expectIncludesAll(html, [
      "<legend>Agent details</legend>",
      "<legend>Assigned users</legend>",
      "Van 1",
      // The agent-details fieldset and the assigned-users fieldset carry their
      // exact classes.
      '<fieldset class="admin-form-section">',
      'class="checkboxes admin-form-section"',
    ]);
  });

  it("explains that agent-class users only see the deliveries page", () => {
    const html = renderPanel();
    assertStringIncludes(
      html,
      "Agent-class users can only see the deliveries page",
    );
  });

  it("lists every user class as an assignable checkbox", () => {
    const html = renderPanel();
    expectIncludesAll(html, [
      'name="userIds"',
      "driver (agent)",
      "boss (manager)",
    ]);
  });

  it("pre-checks the users already assigned to the agent", () => {
    const html = renderPanel(new Set([2]));
    // The assigned user's checkbox is checked; the unassigned one is not.
    expect(html).toMatch(/value="2"[^>]*checked|checked[^>]*value="2"/);
    expect(html).not.toMatch(/value="1"[^>]*checked|checked[^>]*value="1"/);
  });

  it("shows a placeholder when there are no users to assign", () => {
    const html = String(
      LogisticsAgentEditPanel({
        agent,
        selectedUserIds: new Set(),
        users: [],
      }),
    );
    assertStringIncludes(html, "No users to assign yet.");
  });

  it("renders submitted values and an error", () => {
    const html = String(
      LogisticsAgentEditPanel({
        agent,
        error: "Agent name is required",
        selectedUserIds: new Set([1]),
        users,
        values: { name: "Submitted van" },
      }),
    );
    expectIncludesAll(html, [
      'value="Submitted van"',
      "Agent name is required",
    ]);
    expect(html).toMatch(/value="1"[^>]*checked|checked[^>]*value="1"/);
  });
});

describe("logistics agent delete and new pages", () => {
  beforeAll(setupAdminPageTest);

  it("confirms the agent by name with a plain submit button", () => {
    const html = logisticsAgentDeletePage(agent, OWNER_SESSION);
    expectIncludesAll(html, [
      'action="/admin/logistics/7/delete"',
      "delete the logistics agent <strong>Van 1</strong>?",
      "Type the agent name &quot;Van 1&quot; to confirm:",
    ]);
    // The table marks the page as not dangerous, so the submit is the plain
    // (check) button, not the red danger one.
    assert(!html.includes('<button class="danger"'));
  });

  it("renders the add-agent form posting to the logistics base path", () => {
    const html = String(
      LogisticsAgentsPanel({ agents: [], surface: writableLogistics }),
    );
    expectIncludesAll(html, [
      "Add logistics agent",
      "Create agent",
      'action="/admin/logistics"',
      'name="name"',
      'placeholder="Van 1"',
    ]);
  });
});

describeWithEnv(
  "the logistics agents panel",
  { db: true, encryptionKey: true },
  () => {
    beforeEach(async () => {
      await signCsrfToken();
    });

    it("renders agent management with the table and create form", () => {
      const html = String(
        LogisticsAgentsPanel({ agents: [agent], surface: writableLogistics }),
      );

      assert(!html.includes('action="/admin/logistics/has-logistics"'));
      assert(!html.includes('name="hasLogistics"'));
      expectIncludesAll(html, [
        "Logistics agents",
        "Agents (e.g. vans, drivers, or crew)",
        'href="/admin/logistics/7"',
        "Van 1",
        "Add logistics agent",
        "Create agent",
        'action="/admin/logistics"',
      ]);
      // A populated list shows the table, not the empty-state placeholder.
      assert(!html.includes("No logistics agents yet."));
    });

    it("shows the empty-state placeholder with no agents", () => {
      const html = String(
        LogisticsAgentsPanel({ agents: [], surface: writableLogistics }),
      );

      expectIncludesAll(html, ["Logistics agents", "No logistics agents yet."]);
      // No agent rows are rendered.
      assert(!html.includes('href="/admin/logistics/7"'));
    });

    it("shows no create form or edit links in read-only mode", () => {
      using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
      const html = String(
        LogisticsAgentsPanel({ agents: [agent], surface: readOnlyLogistics }),
      );

      expectIncludesAll(html, ["Logistics agents", "Van 1"]);
      assert(!html.includes('action="/admin/logistics"'));
      assert(!html.includes('href="/admin/logistics/7"'));
    });
  },
);
