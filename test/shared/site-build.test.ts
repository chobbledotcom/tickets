import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { setEncryptionKeyForTest } from "#crypto/encryption.ts";
import {
  type BuildSiteResult,
  builderApi,
  type PreparedBuildSite,
} from "#features/builder/build.ts";
import { buildRetainedSite } from "#features/builder/site-build.ts";
import { builtSites } from "#features/built-sites/db.ts";
import { withBuildSiteMocks } from "#test-utils/builder-mocks.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { wrapDbClient } from "#test-utils/record-queries.ts";
import { TEST_SCHEDULED_KEY } from "#test-utils/scheduled.ts";

const BUILD_RESULT = {
  dbProvider: "bunny",
  dbToken: "database-token",
  dbUrl: "libsql://built-site.test",
  defaultHostname: "00001.example.test",
  hostingId: "123",
  hostingProvider: "bunny",
  ok: true,
} satisfies BuildSiteResult;

const PREPARED_SITE = {
  ...BUILD_RESULT,
  scheduledTaskKey: TEST_SCHEDULED_KEY,
} satisfies PreparedBuildSite;

describeWithEnv("site build", { db: true }, () => {
  it("checks builder storage before provider provisioning", async () => {
    using buildStub = stub(builderApi, "buildSite", () =>
      Promise.resolve({ error: "provider should not start", ok: false }),
    );
    setEncryptionKeyForTest(null);
    using _env = withEnv({ DB_ENCRYPTION_KEY: undefined });
    await expect(
      buildRetainedSite("Unchecked Site", { siteName: "Unchecked Site" }),
    ).rejects.toThrow("DB_ENCRYPTION_KEY environment variable is required");
    expect(buildStub.calls).toHaveLength(0);
  });

  it("retains a local bundle before reporting success", async () => {
    let retainedIdSeenByBuild: number | null = null;
    using _buildStub = stub(builderApi, "buildSite", async (input, retain) => {
      await retain(PREPARED_SITE);
      retainedIdSeenByBuild = (await builtSites.getAll())[0]!.id;
      return { ...BUILD_RESULT, ...input };
    });
    const built = await buildRetainedSite("Local Site", {
      code: "local bundle",
      siteName: "Local Site",
    });

    expect(retainedIdSeenByBuild).toBe(built.retainedId);
    expect((await builtSites.getAll())[0]).toMatchObject({
      assignable: false,
      name: "Local Site",
      scheduledTaskKey: TEST_SCHEDULED_KEY,
    });
  });

  it("rejects a builder success that was not retained", async () => {
    using _buildStub = stub(builderApi, "buildSite", () =>
      Promise.resolve(BUILD_RESULT),
    );
    await expect(
      buildRetainedSite("Vanished Site", { siteName: "Vanished Site" }),
    ).rejects.toThrow("Built site was not retained");
  });

  it("reports a failed build without retaining anything", async () => {
    using _buildStub = stub(builderApi, "buildSite", () =>
      Promise.resolve({ error: "provider failed", ok: false as const }),
    );
    const built = await buildRetainedSite("Failed Site", {
      siteName: "Failed Site",
    });

    expect(built.result).toEqual({ error: "provider failed", ok: false });
    expect(built.retainedId).toBe(0);
    expect(await builtSites.getAll()).toHaveLength(0);
  });

  it("removes the retained row when publishing fails", async () => {
    await withBuildSiteMocks(
      async () => {
        const { result } = await buildRetainedSite("Failed Site", {
          siteName: "Failed Site",
        });
        expect(result.ok).toBe(false);
        expect(await builtSites.getAll()).toEqual([]);
      },
      { publishResult: { error: "publish refused", ok: false } },
    );
  });

  it("removes the retained row when the support-message seed fails", async () => {
    using _support = withEnv({ SUPPORT_PAGE_TEXT: "# Seed" });
    await withBuildSiteMocks(
      async () => {
        const { result } = await buildRetainedSite("Failed Site", {
          siteName: "Failed Site",
        });
        expect(result.ok).toBe(false);
        if (result.ok) return;
        assertStringIncludes(result.error, "seed refused");
        expect(await builtSites.getAll()).toEqual([]);
      },
      { supportSeedResult: { error: "seed refused", ok: false } },
    );
  });

  it("keeps the build failure first when the record cannot be deleted", async () => {
    // A delete that cannot run appends its own failure to the answer; the
    // provider error stays the first cause the caller reports.
    await withBuildSiteMocks(
      async () => {
        const restore = wrapDbClient({
          batch: () => {},
          execute: (statement) =>
            statement.sql.startsWith("DELETE FROM built_sites")
              ? Promise.reject(new Error("delete boom"))
              : null,
        });
        const { result } = await buildRetainedSite("Failed Site", {
          siteName: "Failed Site",
        }).finally(restore);
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.error).toBe(
          "publish refused; the retained record could not be deleted: delete boom",
        );
      },
      { publishResult: { error: "publish refused", ok: false } },
    );
  });
});
