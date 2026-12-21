import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { loggedInWithFeatures } from "#test/blackbox/seed.ts";
import { seedLogisticsAgent, seedUser } from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { checkAdminPage } from "./shop.ts";

describeWithEnv("driver choices", { db: true }, () => {
  it("shows the assigned driver but not the editor in the same read", async () => {
    const app = await loggedInWithFeatures();
    const van = await seedLogisticsAgent(app, "North van");
    const driver = await seedUser(app, "landriver", "agent");
    await seedUser(app, "copyeditor", "editor");
    const path = `/admin/logistics/${van}`;
    const saved = await app.submit(
      path,
      { userIds: String(driver) },
      `${path}/edit`,
    );
    expect(saved.status).toBe(303);
    const html = await checkAdminPage(app)(
      path,
      3,
      "North van",
      'checked name="userIds"',
      "landriver (agent)",
    );
    expect(html).not.toContain("copyeditor");
  });
});
