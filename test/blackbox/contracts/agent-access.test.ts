import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createApp, inProcess, type Page } from "#test/blackbox/driver.ts";
import {
  boxText,
  followed,
  formToken,
  loggedIn,
  redirectOf,
  toggleFeature,
} from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAgentSession } from "#test-utils/session.ts";

const invitePage = "/admin/users/new";
const runSheet = "/admin/deliveries";

const expectPaused = (page: Page) => {
  expect(page.status).toBe(200);
  expectIncludesAll(page.html, [
    "Logistics is off",
    "Ask the site owner to turn on Logistics",
    'href="/admin/logout"',
  ]);
  expect(page.html).not.toContain('id="main-nav"');
  expect(page.html).not.toContain(runSheet);
};

describeWithEnv("Delivery agent access", { db: true }, () => {
  it("rejects an invite from an old form while Logistics is off", async () => {
    const owner = await loggedIn();
    const token = await formToken(owner);
    await toggleFeature(owner, token, "logistics", true);
    const form = await owner.get(invitePage);
    expect(form.html).toContain('value="agent"');
    await toggleFeature(owner, token, "logistics", false);
    const fields = { adminLevel: "agent", username: "pauseddriver" };
    const sent = await owner.submitPage(form, "/admin/users", fields);
    const refused = await followed(owner, sent);
    expect(refused.html).toContain("Invalid role");
    expect(refused.html).not.toContain('value="agent"');
    expect(refused.html).toContain('value="manager"');
    const users = await owner.get("/admin/users");
    expect(users.html).not.toContain(fields.username);
    await toggleFeature(owner, token, "logistics", true);
    const invite = await owner.submit(invitePage, fields, "/admin/users");
    expect((await followed(owner, invite)).html).toContain("/join/");
  });

  it("keeps the account and restores access in the same session", async () => {
    const owner = await loggedIn();
    const token = await formToken(owner);
    await toggleFeature(owner, token, "logistics", true);
    const credentials = { password: "driverpass123", username: "driver" };
    const { userId } = await createTestAgentSession(credentials);
    const user = `/admin/users/${userId}`;
    const assignments = `${user}/agents`;
    const panel = await owner.get(assignments);
    expect(panel.html).toContain('href="/admin/logistics"');
    await toggleFeature(owner, token, "logistics", false);
    const overview = await owner.get(user);
    expect(overview.html).toContain(credentials.username);
    expect(overview.html).not.toContain(assignments);
    expect(overview.html).not.toContain("Assigned logistics agents");
    const users = await owner.get("/admin/users");
    expect(users.html).not.toContain("No agents assigned");
    expect((await owner.get(assignments)).status).toBe(404);
    const refused = await owner.postRaw(assignments, { csrfToken: token });
    expect(refused.status).toBe(404);

    const agent = createApp(inProcess);
    const login = await agent.submit("/admin/login", {
      ...credentials,
      returnUrl: `${runSheet}?date=2030-01-01`,
    });
    expectPaused(await followed(agent, login));
    expectPaused(await agent.get("/admin/"));
    expectPaused(await followed(agent, await agent.get("/admin/login")));
    const paused = redirectOf(await agent.get(runSheet));
    expect(paused).toBe("/admin");
    expectPaused(await agent.get(paused));
    expect((await owner.get(runSheet)).status).toBe(404);
    const logout = await agent.get("/admin/logout");
    expect(logout.status).toBe(200);
    const mark = await agent.postRaw(`${runSheet}/mark`, {
      csrfToken: boxText(logout.html, "csrfToken"),
    });
    expect(mark.status).toBe(404);
    await toggleFeature(owner, token, "logistics", true);
    expect((await agent.get("/admin")).location).toBe(runSheet);
    expect((await agent.get(runSheet)).status).toBe(200);
    expect((await owner.get(user)).html).toContain(assignments);
  });
});
