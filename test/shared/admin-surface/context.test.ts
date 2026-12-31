import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { settingsRead } from "#db/settings/read.ts";
import {
  currentAdminSurface,
  currentAdminSurfaceOrNull,
  currentSurfaceAllows,
  ensureAdminSurface,
  withAdminSurface,
} from "#shared/admin-surface/context.ts";
import {
  setupAdminPageTest,
  testAdminSurface,
} from "#test-utils/admin-page-test.ts";
import { withEnv } from "#test-utils/env.ts";

describe("admin surface context", () => {
  beforeAll(setupAdminPageTest);

  it("fails closed outside an active scope", () => {
    expect(currentAdminSurfaceOrNull()).toBeNull();
    expect(() => currentAdminSurface()).toThrow(
      "Admin surface context is not active",
    );
    expect(() => currentSurfaceAllows("settings")).toThrow(
      "Admin surface context is not active",
    );
  });

  it("binds and restores surface synchronously and across errors", () => {
    const owner = testAdminSurface("owner", { builder: true });
    const manager = testAdminSurface("manager", { builder: false });

    const value = withAdminSurface(owner, () => {
      expect(currentAdminSurface()).toBe(owner);
      const inner = withAdminSurface(manager, () => currentAdminSurface());
      expect(inner).toBe(manager);
      expect(currentAdminSurface()).toBe(owner);
      expect(() =>
        withAdminSurface(manager, () => {
          throw new Error("boom");
        }),
      ).toThrow("boom");
      expect(currentAdminSurface()).toBe(owner);
      return "ok";
    });

    expect(value).toBe("ok");
    expect(currentAdminSurfaceOrNull()).toBeNull();
  });

  it("isolates concurrent async scopes with different roles", async () => {
    const owner = testAdminSurface("owner", { builder: true });
    const editor = testAdminSurface("editor", { builder: false });
    const deferred = Promise.withResolvers<void>();

    const ownerTask = withAdminSurface(owner, async () => {
      await deferred.promise;
      return currentAdminSurface().adminLevel;
    });
    const editorTask = withAdminSurface(editor, async () => {
      await Promise.resolve();
      const level = currentAdminSurface().adminLevel;
      deferred.resolve();
      return level;
    });

    expect(await Promise.all([ownerTask, editorTask])).toEqual([
      "owner",
      "editor",
    ]);
    expect(currentAdminSurfaceOrNull()).toBeNull();
  });

  it("computes the live surface when ensureAdminSurface opens a scope", () => {
    using _env = withEnv({
      ADMIN_EMAIL_ADDRESS: undefined,
      BUNNY_API_KEY: undefined,
      BUNNY_DNS_ZONE_ID: undefined,
      BUNNY_SCRIPT_ID: undefined,
      CAN_BUILD_SITES: undefined,
      LOCAL_STORAGE_PATH: undefined,
      READ_ONLY_FROM: undefined,
      STORAGE_ZONE_KEY: undefined,
      STORAGE_ZONE_NAME: undefined,
      UPDATE_IN_PROGRESS: undefined,
    });
    const resolved = ensureAdminSurface("owner", () => currentAdminSurface());
    expect(resolved).toEqual({
      adminLevel: "owner",
      builder: false,
      domains: false,
      enabledFeatures: settingsRead.features,
      mode: "normal",
      storage: false,
      support: false,
    });
    expect(currentAdminSurfaceOrNull()).toBeNull();
  });

  it("keeps ensureAdminSurface bound across an async boundary", async () => {
    const level = await ensureAdminSurface("manager", async () => {
      await Promise.resolve();
      return currentAdminSurface().adminLevel;
    });
    expect(level).toBe("manager");
    expect(currentAdminSurfaceOrNull()).toBeNull();
  });

  it("reuses a matching scope and shadows a mismatched role", () => {
    const customOwner = testAdminSurface("owner", {
      builder: true,
      enabled: ["warehouse"],
    });
    withAdminSurface(customOwner, () => {
      expect(ensureAdminSurface("owner", () => currentAdminSurface())).toBe(
        customOwner,
      );
      const shadowed = ensureAdminSurface("manager", () =>
        currentAdminSurface(),
      );
      expect(shadowed).not.toBe(customOwner);
      expect(shadowed.adminLevel).toBe("manager");
      expect(currentAdminSurface()).toBe(customOwner);
    });
  });

  it("carries, preserves, and overrides settingsNagItems across scopes", () => {
    const first = [{ href: "/admin/settings", label: "First" }];
    const second = [{ href: "/admin/settings/email", label: "Second" }];

    expect(testAdminSurface("owner")).not.toHaveProperty("settingsNagItems");
    expect(
      testAdminSurface("owner", { settingsNagItems: first }).settingsNagItems,
    ).toEqual(first);

    ensureAdminSurface(
      "owner",
      () => {
        const outer = currentAdminSurface();
        expect(outer.settingsNagItems).toBe(first);
        expect(ensureAdminSurface("owner", () => currentAdminSurface())).toBe(
          outer,
        );
        const overridden = ensureAdminSurface(
          "owner",
          () => currentAdminSurface(),
          second,
        );
        expect(overridden).not.toBe(outer);
        expect(overridden.settingsNagItems).toBe(second);
        expect(currentAdminSurface()).toBe(outer);
      },
      first,
    );
  });

  it("checks route access for GET and POST under the active surface", () => {
    const ownerNormal = testAdminSurface("owner");
    const managerNormal = testAdminSurface("manager");
    const ownerReadOnly = testAdminSurface("owner", { mode: "read-only" });

    expect(
      withAdminSurface(ownerNormal, () => currentSurfaceAllows("settings")),
    ).toBe(true);
    expect(
      withAdminSurface(managerNormal, () => currentSurfaceAllows("settings")),
    ).toBe(false);
    expect(
      withAdminSurface(ownerNormal, () =>
        currentSurfaceAllows("statusEdit", "POST"),
      ),
    ).toBe(true);
    expect(
      withAdminSurface(ownerReadOnly, () =>
        currentSurfaceAllows("statusEdit", "POST"),
      ),
    ).toBe(false);
  });
});
