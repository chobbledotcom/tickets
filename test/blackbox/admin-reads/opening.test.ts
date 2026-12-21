import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { loggedIn } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import {
  createKeyedRoleSession,
  createTestScannerSession,
} from "#test-utils/role-sessions.ts";

describeWithEnv("access to admin pages", { db: true }, () => {
  it("checks each visitor's current role after a change on another server", async () => {
    const owner = await loggedIn();
    const manager = await createKeyedRoleSession("manager", {
      csrfToken: "staff-csrf",
      token: "staff-session",
      username: "staff",
    });
    const staff = createApp(inProcess, manager.cookie);
    expect((await staff.get("/admin")).html).toContain("Listings");
    const scanner = await createTestScannerSession();
    await rawDbClient().execute({
      args: [scanner.userId, manager.userId],
      sql: "UPDATE users SET admin_level = (SELECT admin_level FROM users WHERE id = ?) WHERE id = ?",
    });

    const [allowed, limited] = await Promise.all([
      owner.get("/admin"),
      staff.get("/admin"),
    ]);
    expect(allowed.html).toContain("Listings");
    expect(limited.location).toBe("/admin/scanner");
  });

  it("uses only the secure cookie when new settings select a secure domain", async () => {
    const owner = await loggedIn();
    const scanner = await createTestScannerSession();
    const both = createApp(
      inProcess,
      `${owner.cookieHeader()}; __Host-${scanner.cookie}`,
    );
    expect((await both.get("/admin")).html).toContain("Listings");
    await rawDbClient().batch([
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('bunny_subdomain', 'tickets.example.com')",
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('settings_version', '4501')",
    ]);
    expect((await both.get("/admin")).location).toBe("/admin/scanner");
    expect((await owner.get("/admin")).html).toContain('action="/admin/login"');
  });

  it("refuses a revoked session even when the replica still has it", async () => {
    const app = await loggedIn();
    using _remote = withEnv({ DB_URL: "libsql://replica.test" });
    const db = rawDbClient();
    const batch = db.batch.bind(db);
    const replica = new Map<string, ReturnType<typeof batch>>();
    using _lag = stub(db, "batch", (statements, mode) => {
      const key = JSON.stringify(statements);
      const stale = replica.get(key);
      if (mode === "read" && stale) return stale;
      const result = batch(statements, mode);
      // single-assignment-ignore: Keep each reply for the stale replica.
      replica.set(key, result);
      return result;
    });
    expect((await app.get("/admin")).html).toContain("Listings");
    await db.execute("DELETE FROM sessions");
    const page = await app.get("/admin");
    expect(page.html).toContain('action="/admin/login"');
  });
});
