import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const LOGIN_FORM = 'action="/admin/login"';

describeWithEnv("logging out", { db: true }, () => {
  it("the logout page asks to confirm with a form that posts", async () => {
    const app = createApp(inProcess);
    await app.logIn();
    const page = await app.get("/admin/logout");
    expect(page.status).toBe(200);
    expect(page.html).toContain("Are you sure you want to log out?");
    expect(page.html).toMatch(
      /<form\b[^>]*action="\/admin\/logout"[^>]*method="POST"|<form\b[^>]*method="POST"[^>]*action="\/admin\/logout"/,
    );
  });

  it("a logout form cannot close another session of the same account", async () => {
    const first = createApp(inProcess);
    const second = createApp(inProcess);
    await first.logIn();
    await second.logIn();
    const page = await first.get("/admin/logout");

    const refused = await second.submitPage(page, "/admin/logout");
    expect(refused.status).toBe(403);
    expect((await second.get("/admin/logout")).status).toBe(200);

    expect((await first.submitPage(page, "/admin/logout")).status).toBe(303);
    expect((await first.get("/admin/")).html).toContain(LOGIN_FORM);
  });

  it("the session cookie from before the logout no longer opens the admin", async () => {
    const app = createApp(inProcess);
    await app.logIn();
    const cookieBefore = app.cookieHeader();
    expect((await app.get("/admin/")).html).not.toContain(LOGIN_FORM);

    const out = await app.submit("/admin/logout");
    expect(out.status).toBe(303);
    if (out.location === null) throw new Error("The logout named no address.");
    expect((await app.get(out.location)).html).toContain("Logged out");

    const replay = createApp(inProcess, cookieBefore);
    expect((await replay.get("/admin/")).html).toContain(LOGIN_FORM);
    expect((await app.get("/admin/")).html).toContain(LOGIN_FORM);
  });
});
