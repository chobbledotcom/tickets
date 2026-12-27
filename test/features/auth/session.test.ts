import { expect } from "@std/expect";
import { afterEach, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { getAuthenticatedSession } from "#features/auth-session.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { createTestManagerSession, testCookie } from "#test-utils/session.ts";

// ---------------------------------------------------------------------------
// AdminSession.settingsNagItems population
// ---------------------------------------------------------------------------

const SUPERUSER_NAG_HREF = "/admin/settings/account#settings-superuser";

const getOwnerSession = async () => {
  const cookie = await testCookie();
  const request = new Request("http://localhost/admin/", {
    headers: { cookie },
  });
  const session = await getAuthenticatedSession(request);
  expect(session).not.toBeNull();
  return session!;
};

describeWithEnv("AuthSession.settingsNagItems", { db: true }, () => {
  afterEach(() => {
    settings.clearTestOverride("superuser_choice");
  });

  it("owner session includes settingsNagItems computed via getSettingsNagItemsForOwner", async () => {
    using _env = withEnv({ ADMIN_EMAIL_ADDRESS: "admin@example.com" });
    const session = await getOwnerSession();
    expect(session.adminLevel).toBe("owner");
    expect(Array.isArray(session.settingsNagItems)).toBe(true);
    expect(
      session.settingsNagItems!.every(
        (i) => typeof i.label === "string" && typeof i.href === "string",
      ),
    ).toBe(true);
  });

  it("non-owner session does NOT include settingsNagItems", async () => {
    const managerCookie = await createTestManagerSession();
    const request = new Request("http://localhost/admin/", {
      headers: { cookie: managerCookie },
    });
    const session = await getAuthenticatedSession(request);
    expect(session).not.toBeNull();
    expect(session!.adminLevel).toBe("manager");
    expect(session).not.toHaveProperty("settingsNagItems");
  });

  it("settingsNagItems includes superuser nag when conditions are met", async () => {
    using _env = withEnv({ ADMIN_EMAIL_ADDRESS: "admin@example.com" });
    settings.setForTest({ superuser_choice: "" });
    const session = await getOwnerSession();
    const hasSuperuser = session.settingsNagItems!.some(
      (i) => i.href === SUPERUSER_NAG_HREF,
    );
    expect(hasSuperuser).toBe(true);
  });

  it("settingsNagItems does NOT include superuser nag when choice is already 'self-managed'", async () => {
    using _env = withEnv({ ADMIN_EMAIL_ADDRESS: "admin@example.com" });
    settings.setForTest({ superuser_choice: "self-managed" });
    const session = await getOwnerSession();
    expect(
      session.settingsNagItems!.some((i) => i.href === SUPERUSER_NAG_HREF),
    ).toBe(false);
  });
});
