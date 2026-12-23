import { expect } from "@std/expect";
import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { stateCell } from "#scripts/fp.ts";
import {
  estimateTapEventCount,
  skipsDeclaredTests,
} from "#scripts/tap-estimate.ts";
import { type TempPath, tempDir } from "#test-utils/files.ts";

/**
 * The estimate feeds the progress bar: it walks whatever paths the `deno test`
 * arguments name and counts the test declarations it finds in each file.
 */
describe("estimating how many tests a run will report", () => {
  let dir: TempPath;

  beforeEach(() => {
    dir = tempDir();
  });

  afterEach(() => {
    dir.dispose();
  });

  const write = (name: string, body: string): void => {
    const path = `${dir.path}/${name}`;
    Deno.mkdirSync(path.slice(0, path.lastIndexOf("/")), { recursive: true });
    Deno.writeTextFileSync(path, body);
  };

  const estimate = (args: string[]) => estimateTapEventCount(dir.path, args);

  it("counts declarations, object form, and steps in a named file", async () => {
    write(
      "a.test.ts",
      [
        'Deno.test("one", () => {});',
        'describe("group", () => {});',
        'it("two", () => {});',
        'test("three", () => {});',
        "Deno.test{",
        't.step("a step");',
      ].join("\n"),
    );

    expect(await estimate(["a.test.ts"])).toBe(6);
  });

  it("does not count a name that merely ends in one of the keywords", async () => {
    write("b.test.ts", ['myTest("x", () => {});', 'obj.it("y");'].join("\n"));

    expect(await estimate(["b.test.ts"])).toBe(undefined);
  });

  it("walks a folder, skipping non-test files", async () => {
    write("suite/one.test.ts", 'Deno.test("a", () => {});');
    write("suite/helper.ts", 'Deno.test("not a test file", () => {});');
    write("suite/__tests__/two.ts", 'Deno.test("b", () => {});');

    expect(await estimate(["suite"])).toBe(2);
  });

  it("skips node_modules and .git while walking", async () => {
    write("suite/one.test.ts", 'Deno.test("a", () => {});');
    write("suite/node_modules/dep.test.ts", 'Deno.test("b", () => {});');
    write("suite/.git/hook.test.ts", 'Deno.test("c", () => {});');

    expect(await estimate(["suite"])).toBe(1);
  });

  it("accepts an absolute path", async () => {
    write("c.test.ts", 'Deno.test("a", () => {});');

    expect(await estimate([`${dir.path}/c.test.ts`])).toBe(1);
  });

  it("ignores a path that does not exist", async () => {
    expect(await estimate(["missing.test.ts"])).toBe(undefined);
  });

  it("gives no estimate when no paths were named", async () => {
    expect(await estimate(["--filter", "name"])).toBe(undefined);
  });

  it("does not mistake any value-taking flag's value for a file", async () => {
    write("d.test.ts", 'Deno.test("a", () => {});');

    const valueTakingFlags = [
      "--cert",
      "--config",
      "--conditions",
      "--env-file",
      "--ext",
      "--fail-fast",
      "--filter",
      "--ignore",
      "--junit-path",
      "--location",
      "--minimum-dependency-age",
      "--preload",
      "--require",
      "--seed",
      "--shuffle",
      "--v8-flags",
      "--watch",
      "--watch-exclude",
    ];

    for (const flag of valueTakingFlags) {
      expect(await estimate([flag, "d.test.ts"])).toBe(undefined);
    }
  });

  it("still reads the file after a flag that has no value", async () => {
    write("d.test.ts", 'Deno.test("a", () => {});');

    expect(await estimate(["--filter", "--quiet", "d.test.ts"])).toBe(1);
  });

  it("reads the file after a flag that takes no value", async () => {
    write("g.test.ts", 'Deno.test("a", () => {});');

    expect(await estimate(["--quiet", "g.test.ts"])).toBe(1);
  });

  it("does not read a file whose name starts with a dash", async () => {
    write("-odd.test.ts", 'Deno.test("a", () => {});');

    expect(await estimate(["-odd.test.ts"])).toBe(undefined);
  });

  it("stops reading paths after a bare --", async () => {
    write("e.test.ts", 'Deno.test("a", () => {});');

    expect(await estimate(["--", "e.test.ts"])).toBe(undefined);
  });

  it("skips a blank argument and keeps counting the named files", async () => {
    write("b.test.ts", 'Deno.test("one", () => {});');

    expect(await estimate(["", "b.test.ts"])).toBe(1);
  });

  it("skipsDeclaredTests detects filter and fail-fast in both forms", () => {
    expect(skipsDeclaredTests(["test/"])).toBe(false);
    expect(skipsDeclaredTests(["--filter"])).toBe(true);
    expect(skipsDeclaredTests(["--filter", "name", "test/"])).toBe(true);
    expect(skipsDeclaredTests(["--filter=name", "test/"])).toBe(true);
    expect(skipsDeclaredTests(["--fail-fast", "test/"])).toBe(true);
    expect(skipsDeclaredTests(["--fail-fast=2", "test/"])).toBe(true);
    expect(skipsDeclaredTests(["--quiet", "test/"])).toBe(false);
  });

  it("skips a path that stats as neither file nor directory", async () => {
    // A unix socket is neither, and the walk must not read it as a file.
    const listener = Deno.listen({
      path: `${dir.path}/probe.sock`,
      transport: "unix",
    });
    try {
      expect(await estimate(["probe.sock"])).toBe(undefined);
    } finally {
      listener.close();
    }
  });

  it("propagates non-NotFound errors from Deno.stat", async () => {
    using _stat = stub(Deno, "stat", () =>
      Promise.reject(new Deno.errors.PermissionDenied("stat denied")),
    );

    await expect(estimate(["a.test.ts"])).rejects.toThrow("stat denied");
  });

  it("propagates non-NotFound errors when a named file cannot be read", async () => {
    write("c.test.ts", 'Deno.test("a", () => {});');
    using _read = stub(Deno, "readTextFile", () =>
      Promise.reject(new Deno.errors.PermissionDenied("read denied")),
    );

    await expect(estimate(["c.test.ts"])).rejects.toThrow("read denied");
  });

  it("ignores a test file that vanishes before it is read", async () => {
    write("c.test.ts", 'Deno.test("a", () => {});');
    using _read = stub(Deno, "readTextFile", () =>
      Promise.reject(new Deno.errors.NotFound("vanished")),
    );

    expect(await estimate(["c.test.ts"])).toBe(undefined);
  });

  it("gives no estimate when the named files declare no tests", async () => {
    write("f.test.ts", "export const value = 1;");

    expect(await estimate(["f.test.ts"])).toBe(undefined);
  });

  it("keeps file paths after a flag value that matches Object.prototype keys", async () => {
    write("a.test.ts", 'Deno.test("one", () => {});');

    expect(await estimate(["--filter", "toString", "a.test.ts"])).toBe(1);
    expect(await estimate(["--conditions", "constructor", "a.test.ts"])).toBe(
      1,
    );
  });

  it("bounds concurrent file reads when walking many nested test files", async () => {
    const fileCount = 80;
    for (const index of Array.from({ length: fileCount }, (_, i) => i)) {
      const folder = index < 40 ? "many/nested/a" : "many/nested/b";
      write(`${folder}/case-${index}.test.ts`, 'Deno.test("one", () => {});');
    }

    const originalRead = Deno.readTextFile.bind(Deno);
    const tracker = stateCell({ calls: 0, inFlight: 0, maxInFlight: 0 });
    using _read = stub(Deno, "readTextFile", async (path, options) => {
      tracker.update((state) => {
        const inFlight = state.inFlight + 1;
        return {
          calls: state.calls + 1,
          inFlight,
          maxInFlight: Math.max(state.maxInFlight, inFlight),
        };
      });
      try {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return await originalRead(path, options);
      } finally {
        tracker.update((state) => ({ ...state, inFlight: state.inFlight - 1 }));
      }
    });

    const total = await estimate(["many"]);

    expect(total).toBe(fileCount);
    expect(tracker.get()).toEqual({
      calls: fileCount,
      inFlight: 0,
      maxInFlight: 32,
    });
  });
});
