import { join } from "node:path";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { ensureInstalled, isFileAt } from "#scripts/bin-tools.ts";
import { removeTree } from "#scripts/process.ts";

const tempBase = async (): Promise<string> => {
  const dir = await Deno.makeTempDir({ prefix: "bin-tools-" });
  return dir;
};

describe("isFileAt", () => {
  it("is true for a regular file", async () => {
    const dir = await tempBase();
    try {
      const path = join(dir, "file");
      await Deno.writeTextFile(path, "x");
      expect(await isFileAt(path)).toBe(true);
    } finally {
      await removeTree(dir);
    }
  });

  it("is false for a missing path", async () => {
    const dir = await tempBase();
    try {
      expect(await isFileAt(join(dir, "missing"))).toBe(false);
    } finally {
      await removeTree(dir);
    }
  });

  it("is false for a directory", async () => {
    const dir = await tempBase();
    try {
      expect(await isFileAt(dir)).toBe(false);
    } finally {
      await removeTree(dir);
    }
  });
});

describe("ensureInstalled", () => {
  it("installs when the binary is missing, inside the lock", async () => {
    const dir = await tempBase();
    try {
      const binaryPath = join(dir, "tool");
      let lockRuns = 0;
      let installs = 0;
      await ensureInstalled({
        binaryPath,
        install: async () => {
          installs += 1;
          await Deno.writeTextFile(binaryPath, "x");
        },
        lock: async (body) => {
          lockRuns += 1;
          return body();
        },
      });
      expect(installs).toBe(1);
      expect(lockRuns).toBe(1);
      expect(await Deno.readTextFile(binaryPath)).toBe("x");
    } finally {
      await removeTree(dir);
    }
  });

  it("skips the install when the binary already exists", async () => {
    const dir = await tempBase();
    try {
      const binaryPath = join(dir, "tool");
      await Deno.writeTextFile(binaryPath, "present");
      const lock = async <Result>(
        _body: () => Promise<Result>,
      ): Promise<Result> => {
        throw new Error("lock must not run");
      };
      await expect(
        ensureInstalled({
          binaryPath,
          install: () => {
            throw new Error("install must not run");
          },
          lock,
        }),
      ).resolves.toBe(undefined);
    } finally {
      await removeTree(dir);
    }
  });

  it("re-checks inside the lock, so a competing installer is skipped", async () => {
    const dir = await tempBase();
    try {
      const binaryPath = join(dir, "tool");
      let installs = 0;
      await ensureInstalled({
        binaryPath,
        install: async () => {
          installs += 1;
        },
        lock: async (body) => {
          // A competing process lands the binary before our install runs.
          await Deno.writeTextFile(binaryPath, "x");
          return body();
        },
      });
      expect(installs).toBe(0);
    } finally {
      await removeTree(dir);
    }
  });

  it("trusts the usefulness test over the file on disk", async () => {
    const dir = await tempBase();
    try {
      // Nothing lands on disk; the checksum test the caller passes decides.
      const binaryPath = join(dir, "never-created");
      await expect(
        ensureInstalled({
          binaryPath,
          install: () => {
            throw new Error("install must not run");
          },
          isUsable: async () => true,
          lock: async (body) => body(),
        }),
      ).resolves.toBe(undefined);
    } finally {
      await removeTree(dir);
    }
  });
});
