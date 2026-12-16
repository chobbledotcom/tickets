import { assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import { runAstCheckCli } from "#scripts/ast-check/run.ts";
import { countsByPath, countsRose } from "#scripts/check-runner.ts";
import { type TempPath, tempDir } from "#test-utils/files.ts";

describe("the counts a check ratchets on", () => {
  it("counts findings per path and leaves paths without findings out", () => {
    const counts = countsByPath([
      { path: "a.test.ts" },
      { path: "a.test.ts" },
      { path: "b.test.ts" },
    ]);
    expect(counts).toEqual({ "a.test.ts": 2, "b.test.ts": 1 });
  });
});

describe("the per-file check registry runner", () => {
  let dir: TempPath;

  beforeEach(() => {
    dir = tempDir();
  });

  afterEach(() => {
    dir.dispose();
  });

  const writeFile = (relPath: string, content: string) => {
    const full = `${dir.path}/${relPath}`;
    Deno.mkdirSync(full.slice(0, full.lastIndexOf("/")), { recursive: true });
    Deno.writeTextFileSync(full, content);
  };

  const runCli = async (arg: string | undefined, useDefaultRoots = false) => {
    const out: string[] = [];
    const errors: string[] = [];
    const code = await runAstCheckCli(
      arg,
      {
        log: (line: string) => out.push(line),
        logError: (line: string) => errors.push(line),
      },
      useDefaultRoots ? undefined : [dir.path],
    );
    return { code, errors, out };
  };

  const checkOne = async (
    rule: string | undefined,
    relPath: string,
    content: string,
  ) => {
    writeFile(relPath, content);
    return await runCli(rule);
  };

  it("rejects an unknown or missing rule name with exit code 2", async () => {
    const unknown = await checkOne(
      "unknown-rule",
      "src/ok.ts",
      "export const x = 1;\n",
    );
    expect(unknown.code).toBe(2);
    assertStringIncludes(unknown.errors[0] ?? "", "Unknown AST check");

    const missing = await runCli(undefined);
    expect(missing.code).toBe(2);
    assertStringIncludes(missing.errors[0] ?? "", "(none)");
  });

  describe("aliases, empty-catch, double-casts, and nul-composite-keys", () => {
    const expr = (name: string) => `\${${name}}`;

    it("fails and passes aliases", async () => {
      const fail = await checkOne(
        "aliases",
        "src/alias.ts",
        'import { byParent } from "#shared/parents.ts";\n' +
          "export const getChildIds = byParent.getIds;\n",
      );
      expect(fail.code).toBe(1);
      expect(fail.out).toEqual([]);
      expect(fail.errors[0]).toBe(
        `${dir.path}/src/alias.ts:2 [alias-export]: "getChildIds" renames ` +
          "the imported byParent.getIds — export byParent.getIds itself, and " +
          "let callers use it",
      );

      writeFile("src/alias.ts", "export const total = 3;\n");
      const pass = await runCli("aliases");
      expect(pass.code).toBe(0);
      expect(pass.errors).toEqual([]);
      assertArrayIncludes(pass.out, ["Every name says what it names."]);
    });

    it("fails and passes empty-catch", async () => {
      const fail = await checkOne(
        "empty-catch",
        "src/empty.ts",
        "try {\n  save();\n} catch (e) {}\n",
      );
      expect(fail.code).toBe(1);
      assertStringIncludes(
        fail.errors[0] ?? "",
        `${dir.path}/src/empty.ts:3 [empty-catch]`,
      );
      assertStringIncludes(fail.errors[0] ?? "", "no statement and no comment");

      writeFile(
        "src/empty.ts",
        "try {\n  save();\n} catch (e) {\n  log(e);\n}\n",
      );
      const pass = await runCli("empty-catch");
      expect(pass.code).toBe(0);
      assertArrayIncludes(pass.out, [
        "Every catch block says what it does with the error.",
      ]);
    });

    it("fails and passes double-casts", async () => {
      const fail = await checkOne(
        "double-casts",
        "src/cast.ts",
        "export const x = 1 as unknown as string;\n",
      );
      expect(fail.code).toBe(1);
      assertStringIncludes(
        fail.errors[0] ?? "",
        `${dir.path}/src/cast.ts:1 [double-cast]`,
      );

      writeFile("src/cast.ts", "export const x = 1;\n");
      const pass = await runCli("double-casts");
      expect(pass.code).toBe(0);
      assertArrayIncludes(pass.out, ["No file casts through `unknown`."]);
    });

    it("fails and passes nul-composite-keys", async () => {
      const fail = await checkOne(
        "nul-composite-keys",
        "src/bad.ts",
        `export const k = (a: string, b: string) => \`${expr("a")}\\0${expr("b")}\`;\n`,
      );
      expect(fail.code).toBe(1);
      assertStringIncludes(fail.errors[0] ?? "", "[nul-composite-key]");

      writeFile(
        "src/bad.ts",
        `export const x = \`${expr("1")}:${expr("2")}\`;\n`,
      );
      const pass = await runCli("nul-composite-keys");
      expect(pass.code).toBe(0);
      assertArrayIncludes(pass.out, [
        "No template literal joins values with a NUL delimiter.",
      ]);
    });
  });

  describe("file-lengths, comment-ste, and presence-assertions", () => {
    it("checks authored scripts, css, and shell files against the 500-line limit", async () => {
      writeFile("src/aim.ts", "\n".repeat(450));
      const pass = await runCli("file-lengths");
      expect(pass.code).toBe(0);
      assertArrayIncludes(pass.out, [
        "Every source file sits at or under the 500-line limit.",
      ]);

      writeFile("authored.css", "\n".repeat(501));
      writeFile("ui/static/style.css", "\n".repeat(501));
      writeFile("ui/static/logistics-map.css", "\n".repeat(501));
      writeFile("run.sh", "\n".repeat(501));
      const fail = await runCli("file-lengths");
      expect(fail.code).toBe(1);
      expect(fail.errors.slice(0, 2).map((line) => line.split(":")[0])).toEqual(
        [`${dir.path}/authored.css`, `${dir.path}/run.sh`],
      );
    });

    it("checks comment-ste on source files and skips shipped migrations and js", async () => {
      writeFile("src/a.ts", "// don't ship this.\n");
      writeFile("src/doc.ts", "// simply wait.\n");
      writeFile("src/docs/notes.ts", "// Ship it; now.\n");
      const fail = await runCli("comment-ste");
      expect(fail.code).toBe(1);
      expect(
        fail.errors.some((line) =>
          line.includes(`${dir.path}/src/a.ts:1 [contraction]: "don't"`),
        ),
      ).toBe(true);
      expect(
        fail.errors.some((line) =>
          line.includes(`${dir.path}/src/doc.ts:1 [wordy]: "simply"`),
        ),
      ).toBe(true);
      expect(
        fail.errors.some((line) =>
          line.includes(`${dir.path}/src/docs/notes.ts:1 [semicolon]`),
        ),
      ).toBe(true);

      writeFile("src/a.ts", "// Clean prose.\n");
      writeFile("src/doc.ts", "// Clean prose.\n");
      writeFile("src/docs/notes.ts", "// Clean prose.\n");
      writeFile(
        "src/db/migrations/2062-01-01_note.ts",
        "// don't ship this.\n",
      );
      writeFile("src/ui/static/bundle.js", "// simply wait.\n");
      const pass = await runCli("comment-ste");
      expect(pass.code).toBe(0);
      assertArrayIncludes(pass.out, [
        "Every comment in src passes the comment-language checks.",
      ]);
    });

    it("checks presence-assertions only on test files", async () => {
      writeFile("helper.ts", "expect(x).toBeDefined();\n");
      const clean = await runCli("presence-assertions");
      expect(clean.code).toBe(0);
      assertArrayIncludes(clean.out, [
        "No test file holds a presence-only assertion.",
      ]);

      writeFile("sample.test.ts", "expect(x).toBeDefined();\n");
      const dirty = await runCli("presence-assertions");
      expect(dirty.code).toBe(1);
      assertStringIncludes(dirty.errors[0] ?? "", "[presence-only]");
    });
  });

  describe("--all shared single-pass mode and default roots", () => {
    it("runs every registered rule in one pass and reports clean and failing trees", async () => {
      writeFile("src/clean.ts", "// Clean prose.\nexport const ok = 1;\n");
      writeFile("style.css", "body { color: red; }\n");
      const pass = await runCli("--all");
      expect(pass.code).toBe(0);
      expect(pass.errors).toEqual([]);
      expect(pass.out).toHaveLength(12);

      writeFile(
        "src/bad.ts",
        "export const x = 1 as unknown as string;\ntry { f(); } catch (e) {}\n",
      );
      const fail = await runCli("--all");
      expect(fail.code).toBe(1);
      expect(fail.errors.some((line) => line.includes("[double-cast]"))).toBe(
        true,
      );
      expect(fail.errors.some((line) => line.includes("[empty-catch]"))).toBe(
        true,
      );
    });

    it("uses each rule's default roots when no override is passed", async () => {
      const result = await runCli("presence-assertions", true);
      expect(result.code).toBe(0);
      expect(result.errors).toEqual([]);
      assertArrayIncludes(result.out, [
        "No test file holds a presence-only assertion.",
      ]);
    });
  });
});

describe("countsRose", () => {
  it("answers yes only for a rise, missing keys included", () => {
    expect(countsRose({ "a.md": 2 }, { "a.md": 2 })).toBe(false);
    expect(countsRose({ "a.md": 2 }, { "a.md": 1 })).toBe(false);
    expect(countsRose({ "a.md": 2 }, { "a.md": 3 })).toBe(true);
    expect(countsRose({}, { "new.md": 1 })).toBe(true);
    expect(countsRose({ "a.md": 2 }, {})).toBe(false);
  });

  it("ignores inherited Object.prototype keys in recorded counts", () => {
    expect(countsRose({}, { constructor: 1 })).toBe(true);
    expect(countsRose({}, { toString: 1 })).toBe(true);
  });
});
