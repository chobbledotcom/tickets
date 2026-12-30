import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getStorageBackend, resolveStorage } from "#shared/storage/config.ts";
import {
  listFilesWithMeta,
  runWithStorageConfig,
  uploadRaw,
} from "#shared/storage/index.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { tempDir } from "#test-utils/files.ts";
import {
  withLocalStorageEnabled,
  withStorageDisabled,
} from "#test-utils/mocks.ts";
import { STORAGE_TEST_ENV } from "./fixtures.ts";

describeWithEnv("storage environment config", STORAGE_TEST_ENV, () => {
  it("an empty local path keeps storage disabled", async () => {
    using _env = withEnv({ LOCAL_STORAGE_PATH: "" });
    expect(getStorageBackend()).toBe("none");
    await expect(
      uploadRaw(new Uint8Array([1]), "empty-local-path-test/file"),
    ).rejects.toThrow("Storage is not configured");
  });

  it("reads Bunny credentials from their environment keys", () => {
    using _env = withEnv({
      STORAGE_ZONE_KEY: "env-key",
      STORAGE_ZONE_NAME: "env-zone",
    });
    expect(getStorageBackend()).toBe("bunny");
  });

  it("a missing Bunny key does not invent a credential", () => {
    using _env = withEnv({
      STORAGE_ZONE_KEY: undefined,
      STORAGE_ZONE_NAME: "env-zone",
    });
    expect(getStorageBackend()).toBe("none");
  });

  it("a missing Bunny zone does not invent a credential", () => {
    using _env = withEnv({
      STORAGE_ZONE_KEY: "env-key",
      STORAGE_ZONE_NAME: undefined,
    });
    expect(getStorageBackend()).toBe("none");
  });

  it("a scoped config with only the zone name stays disabled", () => {
    runWithStorageConfig(
      { localPath: "", zoneKey: "", zoneName: "myzone" },
      () => expect(getStorageBackend()).toBe("none"),
    );
  });

  it("a scoped config with only the zone key stays disabled", () => {
    runWithStorageConfig(
      { localPath: "", zoneKey: "mykey", zoneName: "" },
      () => expect(getStorageBackend()).toBe("none"),
    );
  });

  it("a scoped Bunny config enables storage", () => {
    runWithStorageConfig({ zoneKey: "mykey", zoneName: "myzone" }, () => {
      expect(getStorageBackend()).toBe("bunny");
    });
  });

  it("a scoped local path enables storage", async () => {
    await withLocalStorageEnabled(async () => {
      await Promise.resolve();
      expect(getStorageBackend()).toBe("local");
    });
  });

  it("an explicit disabled scope overrides environment config", async () => {
    using tmpDir = tempDir();
    using _env = withEnv({
      LOCAL_STORAGE_PATH: tmpDir.path,
      STORAGE_ZONE_KEY: "env-key",
      STORAGE_ZONE_NAME: "env-zone",
    });
    await withStorageDisabled(() => {
      expect(getStorageBackend()).toBe("none");
    });
  });

  it("uses LOCAL_STORAGE_PATH from env when Bunny credentials are absent", async () => {
    using tmpDir = tempDir();
    using _env = withEnv({ LOCAL_STORAGE_PATH: tmpDir.path });
    expect(getStorageBackend()).toBe("local");
    await uploadRaw(new Uint8Array([4, 5]), "acme/env-local.bin");
    expect(await listFilesWithMeta("acme/")).toEqual([
      { name: "acme/env-local.bin", size: 2 },
    ]);
  });

  it("falls back to LOCAL_STORAGE_PATH when only one Bunny credential is set", async () => {
    using tmpDir = tempDir();
    await Deno.writeFile(`${tmpDir.path}/only-local.bin`, new Uint8Array([1]));
    for (const partial of [
      { STORAGE_ZONE_KEY: "", STORAGE_ZONE_NAME: "env-zone" },
      { STORAGE_ZONE_KEY: "env-key", STORAGE_ZONE_NAME: "" },
    ]) {
      using _env = withEnv({ LOCAL_STORAGE_PATH: tmpDir.path, ...partial });
      expect(getStorageBackend()).toBe("local");
      expect(await listFilesWithMeta("")).toEqual([
        { name: "only-local.bin", size: 1 },
      ]);
    }
  });

  it("ignores whitespace-only credentials and local paths and trims active values", () => {
    using tmpDir = tempDir();
    using _blankAll = withEnv({
      LOCAL_STORAGE_PATH: "   ",
      STORAGE_ZONE_KEY: "   ",
      STORAGE_ZONE_NAME: "   ",
    });
    expect(getStorageBackend()).toBe("none");

    using _blankBunny = withEnv({
      LOCAL_STORAGE_PATH: ` ${tmpDir.path} `,
      STORAGE_ZONE_KEY: "  ",
      STORAGE_ZONE_NAME: "env-zone",
    });
    expect(resolveStorage()).toEqual({ kind: "local", path: tmpDir.path });

    using _trimmedBunny = withEnv({
      LOCAL_STORAGE_PATH: tmpDir.path,
      STORAGE_ZONE_KEY: " env-key ",
      STORAGE_ZONE_NAME: " env-zone ",
    });
    expect(resolveStorage()).toEqual({
      kind: "bunny",
      zoneKey: "env-key",
      zoneName: "env-zone",
    });
  });

  it("prefers Bunny credentials over an explicit scoped localPath", () => {
    using tmpDir = tempDir();
    runWithStorageConfig(
      { localPath: tmpDir.path, zoneKey: "mykey", zoneName: "myzone" },
      () => {
        expect(resolveStorage()).toEqual({
          kind: "bunny",
          zoneKey: "mykey",
          zoneName: "myzone",
        });
      },
    );
  });

  it("inherits env LOCAL_STORAGE_PATH when a scoped override omits localPath", () => {
    using tmpDir = tempDir();
    using _env = withEnv({ LOCAL_STORAGE_PATH: tmpDir.path });
    runWithStorageConfig({ zoneKey: "", zoneName: "" }, () => {
      expect(resolveStorage()).toEqual({ kind: "local", path: tmpDir.path });
    });
  });

  it("rejects listFilesWithMeta when storage is not configured", async () => {
    await expect(listFilesWithMeta("acme/")).rejects.toThrow(
      "Storage is not configured",
    );
  });
});
