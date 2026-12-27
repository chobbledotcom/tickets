import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  followed,
  formToken,
  loggedIn,
  toggleFeature,
} from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const invitePage = "/admin/users/new";

describeWithEnv("Delivery agent invitations", { db: true }, () => {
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
});
