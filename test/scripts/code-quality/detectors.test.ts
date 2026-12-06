import { join } from "node:path";
import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  detectAliasing,
  detectModuleLevelLet,
  detectThenUsage,
  findInMemoryStateViolations,
  findRawDbViolation,
  getAllFilesWithExt,
} from "#test/scripts/code-quality/source-rules.ts";
import { tempDir } from "#test-utils/files.ts";

describe("getAllFilesWithExt", () => {
  test("collects matching files recursively and ignores other extensions", async () => {
    using temp = tempDir();
    const dir = temp.path;
    await Deno.mkdir(join(dir, "sub"));
    await Deno.writeTextFile(join(dir, "a.ts"), "");
    await Deno.writeTextFile(join(dir, "b.tsx"), "");
    await Deno.writeTextFile(join(dir, "c.txt"), "");
    await Deno.writeTextFile(join(dir, "sub", "d.ts"), "");
    await Deno.writeTextFile(join(dir, "sub", "e.tsx"), "");

    const ts = await getAllFilesWithExt(dir, ".ts");
    expect(ts.sort()).toEqual([join(dir, "a.ts"), join(dir, "sub", "d.ts")]);

    const tsx = await getAllFilesWithExt(dir, ".tsx");
    expect(tsx.sort()).toEqual([join(dir, "b.tsx"), join(dir, "sub", "e.tsx")]);
  });

  test("returns an empty list for a directory with no matches", async () => {
    using temp = tempDir();
    await Deno.writeTextFile(join(temp.path, "only.md"), "");
    expect(await getAllFilesWithExt(temp.path, ".ts")).toEqual([]);
  });
});

describe("findInMemoryStateViolations", () => {
  test("flags a module-level Map assignment", () => {
    expect(
      findInMemoryStateViolations(
        "shared/x.ts",
        "const cache = new Map();",
        [],
      ),
    ).toEqual(["shared/x.ts: Module-level Map (use database instead)"]);
  });

  test("flags a module-level Set assignment", () => {
    expect(
      findInMemoryStateViolations("shared/x.ts", "let seen = new Set();", []),
    ).toEqual(["shared/x.ts: Module-level Set (use database instead)"]);
  });

  test("flags a module-level typed Map declaration", () => {
    expect(
      findInMemoryStateViolations(
        "shared/x.ts",
        "const cache: Map<string, number> = build();",
        [],
      ),
    ).toEqual(["shared/x.ts: Module-level typed Map (use database instead)"]);
  });

  test("flags a module-level typed Set declaration", () => {
    expect(
      findInMemoryStateViolations(
        "shared/x.ts",
        "export const seen: Set<string> = build();",
        [],
      ),
    ).toEqual(["shared/x.ts: Module-level typed Set (use database instead)"]);
  });

  test("does not flag clean content", () => {
    expect(
      findInMemoryStateViolations("shared/x.ts", "const x = 1;", []),
    ).toEqual([]);
  });

  test("does not flag an indented (non-module-level) Map", () => {
    expect(
      findInMemoryStateViolations(
        "shared/x.ts",
        "function f() {\n  const m = new Map();\n}",
        [],
      ),
    ).toEqual([]);
  });

  test("skips files on the allow-list even when they match", () => {
    expect(
      findInMemoryStateViolations("shared/x.ts", "const cache = new Map();", [
        "shared/x.ts",
      ]),
    ).toEqual([]);
  });
});

describe("findRawDbViolation", () => {
  test("flags a direct getDb().execute call", () => {
    expect(
      findRawDbViolation("features/y.ts", "await getDb().execute(sql);", []),
    ).toBe(
      "features/y.ts: use execute()/queryOne()/queryAll()/executeBatch() from #shared/db/client.ts instead of getDb().execute/.batch",
    );
  });

  test("flags a direct getDb().batch call", () => {
    assertStringIncludes(
      findRawDbViolation("features/y.ts", "await getDb().batch(stmts);", []) ??
        "",
      "instead of getDb().execute/.batch",
    );
  });

  test("returns null for clean content", () => {
    expect(findRawDbViolation("features/y.ts", "await execute(sql);", [])).toBe(
      null,
    );
  });

  test("returns null for a file under an allowed prefix", () => {
    expect(
      findRawDbViolation("shared/db/migrations/001.ts", "getDb().execute(x);", [
        "shared/db/migrations/",
      ]),
    ).toBe(null);
  });
});

describe("detectAliasing", () => {
  test("flags an identifier-to-identifier const alias", () => {
    expect(detectAliasing("src/a.ts", "const myFn = someFn;", 7)).toBe(
      "src/a.ts:7: const myFn = someFn (use import { someFn as myFn } instead)",
    );
  });

  test("flags an exported alias", () => {
    expect(detectAliasing("src/a.ts", "export const a = b;", 3)).toBe(
      "src/a.ts:3: const a = b (use import { b as a } instead)",
    );
  });

  test("does not flag assignment of a literal", () => {
    expect(detectAliasing("src/a.ts", "const n = 123;", 1)).toBe(null);
  });

  test("does not flag a call expression", () => {
    expect(detectAliasing("src/a.ts", "const x = build();", 1)).toBe(null);
  });

  test("does not flag a let binding", () => {
    expect(detectAliasing("src/a.ts", "let x = y;", 1)).toBe(null);
  });
});

describe("detectModuleLevelLet", () => {
  test("flags a module-level let", () => {
    expect(detectModuleLevelLet("src/a.ts", "let counter = 0;", 7)).toBe(
      "src/a.ts:7: let counter = 0;... (use const with once()/lazyRef())",
    );
  });

  test("flags an exported let", () => {
    expect(detectModuleLevelLet("src/a.ts", "export let x = 1;", 2)).toBe(
      "src/a.ts:2: export let x = 1;... (use const with once()/lazyRef())",
    );
  });

  test("truncates the reported line to 50 characters", () => {
    const long = `let x = ${"a".repeat(80)};`;
    expect(detectModuleLevelLet("src/a.ts", long, 1)).toBe(
      `src/a.ts:1: ${long.slice(0, 50)}... (use const with once()/lazyRef())`,
    );
  });

  test("does not flag an indented let", () => {
    expect(detectModuleLevelLet("src/a.ts", "  let x = 1;", 1)).toBe(null);
  });

  test("does not flag const", () => {
    expect(detectModuleLevelLet("src/a.ts", "const x = 1;", 1)).toBe(null);
  });

  test("does not flag an identifier that merely starts with 'let'", () => {
    expect(detectModuleLevelLet("src/a.ts", "letter = 1;", 1)).toBe(null);
  });
});

describe("detectThenUsage", () => {
  test("flags a .then() call and trims leading whitespace", () => {
    expect(detectThenUsage("src/a.ts", "  promise.then(handle);", 4)).toBe(
      "src/a.ts:4: promise.then(handle);... (use async/await instead)",
    );
  });

  test("flags .then with whitespace before the paren", () => {
    expect(detectThenUsage("src/a.ts", "p.then ();", 1)).toBe(
      "src/a.ts:1: p.then ();... (use async/await instead)",
    );
  });

  test("returns null for async/await code", () => {
    expect(detectThenUsage("src/a.ts", "await promise;", 1)).toBe(null);
  });

  test("returns null when 'then' is not a method call", () => {
    expect(detectThenUsage("src/a.ts", "const then = 1;", 1)).toBe(null);
  });
});
