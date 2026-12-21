import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { logisticsAgents } from "#db/logistics-agents.ts";
import { records } from "#db/record-table.ts";
import { userAgents } from "#db/user-agents.ts";
import { deleteUser, getUserByUsername } from "#db/users.ts";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import {
  expectHtml,
  expectIncludesAll,
  expectSeeOther,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import {
  adminFormPost,
  adminGet,
  createTestAgentSession,
} from "#test-utils/session.ts";
import { enableFeature } from "#test-utils/settings.ts";
import { testStatus } from "#test-utils/status-tests.ts";
import { paramsFromEntries } from "#test-utils/test-browser/helpers.ts";

const inviteAgent = (username: string, agentId?: string) =>
  adminFormPost("/admin/users", {
    adminLevel: "agent",
    username,
    ...(agentId ? { agentIds: agentId } : {}),
  });

const enableLogisticsWithVan = async () => {
  await enableFeature("logistics");
  return await records.logistics_agents.insert({ name: "Van 1" });
};

const vanWithAssignedAgent = async (token: string, username: string) => {
  const van = await enableLogisticsWithVan();
  const { userId } = await createTestAgentSession({
    agentIds: [van.id],
    token,
    username,
  });
  return { userId, van };
};

describeWithEnv("server (agent user management)", { db: true }, () => {
  it("inviting an agent persists their assigned logistics agents", async () => {
    const van = await enableLogisticsWithVan();

    const { response } = await inviteAgent("driverbob", String(van.id));
    expect(response.status).toBe(303);

    const user = await getUserByUsername("driverbob");
    expect(await userAgents.getIds(user!.id)).toEqual([van.id]);
  });

  it("keeps the chosen vans when the username is taken", async () => {
    const username = "driverlee";
    const { userId, van } = await vanWithAssignedAgent("ulee", username);
    const second = await records.logistics_agents.insert({ name: "Van 2" });
    const third = await records.logistics_agents.insert({ name: "Van 3" });
    const agentIds = [String(second.id), String(third.id)];
    const { response } = await adminFormPost("/admin/users", {
      adminLevel: "agent",
      agentIds,
      password: "private-password",
      username,
    });
    const html = await expectFormError(response, undefined, 409);
    const fields = paramsFromEntries(html);
    expect(fields.get("username")).toBe(username);
    expect(fields.get("adminLevel")).toBe("agent");
    expect(fields.getAll("agentIds")).toEqual(agentIds);
    expect(html).not.toContain("private-password");
    expect(await userAgents.getIds(userId)).toEqual([van.id]);
  });

  it("inviting an agent drops unknown agent ids", async () => {
    await enableLogisticsWithVan();

    const { response } = await inviteAgent("driverjoe", "99999");
    expect(response.status).toBe(303);

    const user = await getUserByUsername("driverjoe");
    expect(await userAgents.getIds(user!.id)).toEqual([]);
  });

  it("the manage page lists an agent user's assigned logistics agents", async () => {
    const { userId } = await vanWithAssignedAgent("umanage", "drivermanage");

    await expectHtml(await adminGet(`/admin/users/${userId}`), {
      contains: [
        "drivermanage",
        "Van 1",
        'class="entity-tabs"',
        `href="/admin/users/${userId}"`,
        `href="/admin/users/${userId}/agents"`,
        `href="/admin/users/${userId}/actions"`,
      ],
      status: 200,
    });
  });

  it("the Actions tab offers deletion for another user", async () => {
    const { userId } = await vanWithAssignedAgent("uactions", "driveractions");

    await expectHtml(await adminGet(`/admin/users/${userId}/actions`), {
      contains: [`href="/admin/users/${userId}/delete"`],
      status: 200,
    });
  });

  it("the manage page hides agent assignment for a non-agent user", async () => {
    const html = await (await adminGet("/admin/users/1")).text();
    assert(!html.includes("/admin/users/1/agents"));
  });

  it("the manage page hides deleting the current user", async () => {
    const html = await (await adminGet("/admin/users/1")).text();
    assert(!html.includes("/admin/users/1/actions"));
  });

  it("the manage page hides write routes in read-only mode", async () => {
    const { userId } = await vanWithAssignedAgent(
      "uareadonly",
      "driverreadonly",
    );
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });

    const html = await (await adminGet(`/admin/users/${userId}`)).text();
    assert(!html.includes(`/admin/users/${userId}/agents`));
    assert(!html.includes(`/admin/users/${userId}/actions`));
  });

  it("the agent assignment page is unavailable in read-only mode", async () => {
    const { userId } = await vanWithAssignedAgent(
      "uareadonlytab",
      "driverreadonlytab",
    );
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });

    const response = await adminGet(`/admin/users/${userId}/agents`);
    expect(response.status).toBe(503);
    expect(response.headers.get("location")).toBeNull();
  });

  it("the edit-agents page renders the agent's checkboxes", async () => {
    const { userId } = await vanWithAssignedAgent("ua1", "driveredit");

    await expectHtml(await adminGet(`/admin/users/${userId}/agents`), {
      contains: ["Assigned agents for driveredit", 'name="agentIds"'],
      status: 200,
    });
  });

  it("the edit-agents form saves the chosen agents", async () => {
    const van = await enableLogisticsWithVan();
    const { userId } = await createTestAgentSession({
      token: "ua2",
      username: "driversave",
    });

    const { response } = await adminFormPost(`/admin/users/${userId}/agents`, {
      agentIds: String(van.id),
    });
    expectSeeOther(response, "/admin/users");
    expect(await userAgents.getIds(userId)).toEqual([van.id]);
  });

  // User 1 is the owner created during setup — not a delivery agent.
  testStatus(404, {
    "editing agents for a missing user is a 404": () =>
      adminGet("/admin/users/99999/agents"),
    "editing agents for a non-agent user is rejected": () =>
      adminGet("/admin/users/1/agents"),
    "posting agents for a missing user is a 404": async () =>
      (await adminFormPost("/admin/users/99999/agents", { agentIds: "1" }))
        .response,
  });

  it("the users list shows an agent's assigned agent names", async () => {
    await vanWithAssignedAgent("ua4", "listedagent");

    const response = await adminGet("/admin/users");
    expect(response.status).toBe(200);
    const html = await response.text();
    expectIncludesAll(html, ["listedagent", "Van 1"]);
  });

  it("posting agents for a non-agent user is rejected", async () => {
    const { response } = await adminFormPost("/admin/users/1/agents", {
      agentIds: "1",
    });
    expect(response.status).toBe(422);
  });

  it("deleting an agent user removes their links but keeps the agents", async () => {
    const { van, userId } = await vanWithAssignedAgent("ua6", "driverdel");
    expect(await userAgents.getIds(userId)).toEqual([van.id]);

    await deleteUser(userId);

    expect(await userAgents.getIds(userId)).toEqual([]);
    const agents = await logisticsAgents.getAll();
    expect(agents.some((a) => a.id === van.id)).toBe(true);
  });
});
