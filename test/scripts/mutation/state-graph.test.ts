import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  collectModuleGraphFiles,
  collectStateBuilderFiles,
  STATE_BUILDER_ROOT,
  staticGraphFiles,
} from "#scripts/mutation/state-graph.ts";
import { tempDir } from "#test-utils/files.ts";

/** Scratch modules: an entry with one static import, one dynamic import, and
 * one data: import (a non-file module that must be left out), plus a file
 * nothing imports. */
const SCRATCH_MODULES: Record<string, string> = {
  "dynamic-dep.ts": "export const dynamicDep = 2;\n",
  "entry.ts": [
    'import "./static-dep.ts";',
    'import "data:text/typescript,export const zero = 0;";',
    'export const load = () => import("./dynamic-dep.ts");',
    "",
  ].join("\n"),
  "static-dep.ts": "export const staticDep = 1;\n",
  "unrelated.ts": "export const unrelated = 3;\n",
};

describe("mutation > state graph", () => {
  const writeScratchModules = async (root: string): Promise<void> => {
    for (const [name, source] of Object.entries(SCRATCH_MODULES)) {
      await Deno.writeTextFile(`${root}/${name}`, source);
    }
  };

  it("collects the entry plus its static and dynamic imports, nothing else", async () => {
    using temp = tempDir({ prefix: "tickets-state-graph-" });
    const root = temp.path;
    await writeScratchModules(root);
    const files = await collectModuleGraphFiles("entry.ts", root);
    // Exact set: unrelated.ts is not imported and the data: module is not a
    // file, so neither may appear.
    expect([...files].sort()).toEqual([
      `${root}/dynamic-dep.ts`,
      `${root}/entry.ts`,
      `${root}/static-dep.ts`,
    ]);
  });

  it("fails loudly when a module cannot be resolved", async () => {
    // `deno info` exits 0 for an unresolvable module and reports the failure
    // inside the JSON; silently skipping it would under-count the graph.
    using temp = tempDir({ prefix: "tickets-state-graph-" });
    await expect(
      collectModuleGraphFiles("missing.ts", temp.path),
    ).rejects.toThrow("Module not found");
  });

  it("fails loudly with the dependency error when an import specifier cannot resolve", async () => {
    using temp = tempDir({ prefix: "tickets-state-graph-" });
    await Deno.writeTextFile(
      `${temp.path}/types.ts`,
      "export type Shape = number;\n",
    );
    await Deno.writeTextFile(
      `${temp.path}/entry.ts`,
      'import type { Shape } from "./types.ts";\nimport "not-a-mapped-package";\nexport const n: Shape = 1;\n',
    );
    await expect(
      collectModuleGraphFiles("entry.ts", temp.path),
    ).rejects.toThrow(/deno info --json entry\.ts: .*not-a-mapped-package/);
  });

  it("fails loudly when deno info itself fails", async () => {
    using temp = tempDir({ prefix: "tickets-state-graph-" });
    // A malformed deno.json in the cwd makes `deno info` exit non-zero
    // before it can emit any graph.
    await Deno.writeTextFile(`${temp.path}/deno.json`, "{invalid");
    await expect(
      collectModuleGraphFiles("entry.ts", temp.path),
    ).rejects.toThrow("deno info --json entry.ts failed (exit 1)");
  });

  it("the state-builder root points at a real module", async () => {
    // Tests run from the project root, so the relative constant resolves. If
    // test-state.ts ever moves, this pins the constant to move with it.
    const stat = await Deno.stat(STATE_BUILDER_ROOT);
    expect(stat.isFile).toBe(true);
  });

  it("collects no state-builder files when no prebuilt state is exported", async () => {
    // A run without the harness exports no prebuilt state, so there is
    // nothing a mutant could seed from.
    const envWasSet = Deno.env.get("TICKETS_TEST_STATE_DIR");
    try {
      Deno.env.delete("TICKETS_TEST_STATE_DIR");
      expect(await collectStateBuilderFiles()).toBe(null);
    } finally {
      if (envWasSet !== undefined) {
        Deno.env.set("TICKETS_TEST_STATE_DIR", envWasSet);
      }
    }
  });

  it("collects the state-builder graph once the state is exported", async () => {
    // The exported state's directory is the only thing that changes the
    // answer; the walk itself is the collected graph over the fixed root.
    const envWasSet = Deno.env.get("TICKETS_TEST_STATE_DIR");
    try {
      Deno.env.set("TICKETS_TEST_STATE_DIR", "/tmp/tickets-test-state");
      const files = await collectStateBuilderFiles(() =>
        Promise.resolve(new Set(["/work/test/test-utils/test-state.ts"])),
      );
      expect([...files!].sort()).toEqual([
        "/work/test/test-utils/test-state.ts",
      ]);
    } finally {
      if (envWasSet === undefined) {
        Deno.env.delete("TICKETS_TEST_STATE_DIR");
      } else {
        Deno.env.set("TICKETS_TEST_STATE_DIR", envWasSet);
      }
    }
  });

  it("staticGraphFiles excludes a dynamic-import-only dep but keeps its static siblings", async () => {
    // The cold-start regression test relies on `staticGraphFiles` walking
    // only static imports: a module behind `await import(...)` must not
    // appear even though `deno info` lists it in the graph. A static
    // sibling must still appear.
    using temp = tempDir({ prefix: "tickets-state-graph-" });
    const root = temp.path;
    await writeScratchModules(root);
    const files = await staticGraphFiles("entry.ts", root);
    // dynamic-dep.ts is only reachable via `await import()`, so it is
    // deferred and must not be on the static path; unrelated.ts is not
    // imported at all; the data: module is not a file.
    expect([...files].sort()).toEqual([
      `${root}/entry.ts`,
      `${root}/static-dep.ts`,
    ]);
  });
});
