import { assertExists } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { loggedInWithFeatures } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";

const COLLECTIONS = [
  ["/admin/attributes", { name: "" }, "Attribute name is required"],
  [
    "/admin/holidays",
    { endDate: "2027-12-25", name: "", startDate: "2027-12-25" },
    "Holiday name is required",
  ],
  ["/admin/logistics", { name: "" }, "Agent name is required"],
  [
    "/admin/questions",
    { displayType: "radio", text: "" },
    "Question text is required",
  ],
  ["/admin/settings/statuses", { name: "" }, "Please enter a name"],
] as const;

describeWithEnv("Settings collection Add pages", { db: true }, () => {
  it("offers Add only in the menu, and a rejected create returns to the form", async () => {
    const app = await loggedInWithFeatures();
    const settings = await app.get("/admin/settings");
    for (const [list, invalid, message] of COLLECTIONS) {
      const add = `${list}/new`;
      const addHref = `href="${add}"`;
      const formAction = `action="${list}"`;
      expect(settings.html, list).toContain(`href="${list}"`);
      expect(settings.html, list).not.toContain(addHref);

      const page = await app.get(list);
      expect(page.status, list).toBe(200);
      expect(page.html.split(addHref).length - 1, list).toBe(2);
      expect(page.html, list).not.toContain(formAction);

      const { location, status } = await app.submit(add, invalid, list);
      expect(status, add).toBe(302);
      assertExists(location, add);
      expect(new URL(location, "http://localhost").pathname).toBe(add);
      const retry = await app.get(location);
      expect(retry.status, add).toBe(200);
      expect(retry.html, add).toContain(formAction);
      expect(retry.html, add).toContain(message);
    }
  });

  it("keeps the collection lists without Add in read-only mode", async () => {
    const app = await loggedInWithFeatures();
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    for (const [list] of COLLECTIONS) {
      const add = `${list}/new`;
      const page = await app.get(list);
      expect(page.status, list).toBe(200);
      expect(page.html, list).toContain(`href="${list}"`);
      expect(page.html, list).not.toContain(`href="${add}"`);
      expect(await app.get(add), add).toMatchObject({
        location: "/read-only",
        status: 302,
      });
    }
  });

  it("does not show Add when the feature hides its collection", async () => {
    const app = createApp(inProcess);
    await app.logIn();
    for (const feature of ["attributes", "logistics", "questions"]) {
      await app.submit(`/admin/features/${feature}`, { enabled: "false" });
      const list = `/admin/${feature}`;
      const page = await app.get(list);
      expect(page.status, list).toBe(200);
      expect(page.html, list).not.toContain(`href="${list}"`);
      expect(page.html, list).not.toContain(`href="${list}/new"`);
    }
  });
});
