import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import { createTestDb, describeWithEnv, resetDb } from "#test-utils/db.ts";
import { createTestInvite } from "#test-utils/db-helpers/misc.ts";

const followLocation = async (app: App, location: string | null) => {
  expect(location).not.toBeNull();
  return await app.get(location as string);
};

describeWithEnv("verbatim password handling", { db: true }, () => {
  it("preserves surrounding spaces across setup, login, change password, and join", async () => {
    resetDb();
    await createTestDb();
    const app = createApp(inProcess);

    const mismatched = await app.submit("/setup/", {
      acceptAgreement: "yes",
      adminPassword: "abcdefgh ",
      adminPasswordConfirm: "abcdefgh",
      adminUsername: "owner",
      country: "GB",
    });
    expect(mismatched.status).toBe(400);
    expect(mismatched.html).toContain("Passwords do not match");

    const completed = await app.submit("/setup/", {
      acceptAgreement: "yes",
      adminPassword: "abcdefgh ",
      adminPasswordConfirm: "abcdefgh ",
      adminUsername: "owner",
      country: "GB",
    });
    expect(completed.status).toBe(302);
    expect(completed.location).toBe("/setup/complete");

    const trimmedLogin = await app.logIn("owner", "abcdefgh");
    expect(trimmedLogin.status).toBe(302);
    const rejectedPage = await followLocation(app, trimmedLogin.location);
    expect(rejectedPage.html).toContain("Username or password was wrong");

    const exactLogin = await app.logIn("owner", "abcdefgh ");
    expect(exactLogin.status).toBe(302);
    const dashboard = await followLocation(app, exactLogin.location);
    expect(dashboard.html).toContain("/admin/logout");

    const badChange = await app.submit(
      "/admin/settings/account",
      {
        currentPassword: "abcdefgh ",
        newPassword: " newpass1 ",
        newPasswordConfirm: "newpass1",
      },
      "/admin/settings",
    );
    expect(badChange.status).toBe(302);
    const badChangePage = await followLocation(app, badChange.location);
    expect(badChangePage.html).toContain("New passwords do not match");

    const goodChange = await app.submit(
      "/admin/settings/account",
      {
        currentPassword: "abcdefgh ",
        newPassword: " newpass1 ",
        newPasswordConfirm: " newpass1 ",
      },
      "/admin/settings",
    );
    expect(goodChange.status).toBe(302);
    const changedPage = await followLocation(app, goodChange.location);
    expect(changedPage.html).toContain("Password changed");

    const staleLogin = await app.logIn("owner", "newpass1");
    expect(staleLogin.status).toBe(302);
    const stalePage = await followLocation(app, staleLogin.location);
    expect(stalePage.html).toContain("Username or password was wrong");

    const updatedLogin = await app.logIn("owner", " newpass1 ");
    expect(updatedLogin.status).toBe(302);
    const updatedDashboard = await followLocation(app, updatedLogin.location);
    expect(updatedDashboard.html).toContain("/admin/logout");

    const invite = await createTestInvite("invited", "editor");
    const joinPath = `/join/${invite.inviteCode}`;
    const guest = createApp(inProcess);
    const badJoin = await guest.submit(joinPath, {
      password: " joinpass1 ",
      passwordConfirm: "joinpass1",
    });
    expect(badJoin.status).toBe(302);
    const badJoinPage = await followLocation(guest, badJoin.location);
    expect(badJoinPage.html).toContain("Passwords do not match");

    const goodJoin = await guest.submit(joinPath, {
      password: " joinpass1 ",
      passwordConfirm: " joinpass1 ",
    });
    expect(goodJoin.status).toBe(302);
    expect(goodJoin.location).toMatch(/^\/join\/complete(?:\?|$)/);

    const wrongJoinLogin = await guest.logIn("invited", "joinpass1");
    expect(wrongJoinLogin.status).toBe(302);
    const wrongJoinPage = await followLocation(guest, wrongJoinLogin.location);
    expect(wrongJoinPage.html).toContain("Username or password was wrong");

    const rightJoinLogin = await guest.logIn("invited", " joinpass1 ");
    expect(rightJoinLogin.status).toBe(302);
    expect(rightJoinLogin.location).toMatch(/^\/admin\/listings(?:\?|$)/);
  });
});
