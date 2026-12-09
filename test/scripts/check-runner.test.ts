import { assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import { runAstCheckCli } from "#scripts/ast-check/run.ts";
import { runAliasCheck } from "#scripts/check-aliases/run.ts";
import { runDoubleCastsCheck } from "#scripts/check-double-casts/run.ts";
import { runEmptyCatchCheck } from "#scripts/check-empty-catch/run.ts";
import { runFileLengthCheck } from "#scripts/check-file-lengths/run.ts";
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

describe("the per-file check runners", () => {
  let dir: TempPath;

  beforeEach(() => {
    dir = tempDir();
  });

  afterEach(() => {
    dir.dispose();
  });

  /** A check that takes the trees and reports its findings: the shape every
   * per-file runner has, whatever else it also reads. */
  type Check = (
    roots: readonly string[],
    output: { log: (l: string) => void; logError: (l: string) => void },
  ) => Promise<number>;

  /** Write one TypeScript file, run a check over the temp folder, and hand
   * back the exit code plus the lines sent to each logger. */
  const check = async (run: Check, name: string, content: string) => {
    Deno.mkdirSync(`${dir.path}/src`);
    Deno.writeTextFileSync(`${dir.path}/src/${name}`, content);
    const out: string[] = [];
    const errors: string[] = [];
    const code = await run([dir.path], {
      log: (line: string) => out.push(line),
      logError: (line: string) => errors.push(line),
    });
    return { code, errors, out };
  };

  describe("aliases", () => {
    it("fails naming the export that renames an import", async () => {
      const { code, errors, out } = await check(
        runAliasCheck,
        "alias.ts",
        'import { byParent } from "#shared/parents.ts";\n' +
          "export const getChildIds = byParent.getIds;\n",
      );
      expect(code).toBe(1);
      expect(out).toEqual([]);
      expect(errors[0]).toBe(
        `${dir.path}/src/alias.ts:2 [alias-export]: "getChildIds" renames ` +
          "the imported byParent.getIds — export byParent.getIds itself, and " +
          "let callers use it",
      );
    });

    it("passes a tree with no alias", async () => {
      const { code, errors, out } = await check(
        runAliasCheck,
        "plain.ts",
        "export const total = 3;\n",
      );
      expect(code).toBe(0);
      expect(errors).toEqual([]);
      assertArrayIncludes(out, ["Every name says what it names."]);
    });
  });

  describe("empty catch", () => {
    it("fails naming the catch that says nothing", async () => {
      const { code, errors } = await check(
        runEmptyCatchCheck,
        "empty.ts",
        "try {\n  save();\n} catch (e) {}\n",
      );
      expect(code).toBe(1);
      assertStringIncludes(
        errors[0] ?? "",
        `${dir.path}/src/empty.ts:3 [empty-catch]`,
      );
      assertStringIncludes(errors[0] ?? "", "no statement and no comment");
    });

    it("passes a tree whose catches explain themselves", async () => {
      const { code, out } = await check(
        runEmptyCatchCheck,
        "caught.ts",
        "try {\n  save();\n} catch (e) {\n  recover(e);\n}\n",
      );
      expect(code).toBe(0);
      assertArrayIncludes(out, [
        "Every catch block says what it does with the error.",
      ]);
    });
  });

  describe("double casts", () => {
    it("fails naming the cast through unknown", async () => {
      const { code, errors } = await check(
        runDoubleCastsCheck,
        "cast.ts",
        "export const x = 1 as unknown as string;\n",
      );
      expect(code).toBe(1);
      assertStringIncludes(
        errors[0] ?? "",
        `${dir.path}/src/cast.ts:1 [double-cast]`,
      );
    });

    it("passes a tree with no cast through unknown", async () => {
      const { code, out } = await check(
        runDoubleCastsCheck,
        "clean.ts",
        "export const x = 1;\n",
      );
      expect(code).toBe(0);
      assertArrayIncludes(out, ["No file casts through `unknown`."]);
    });
  });

  describe("file lengths", () => {
    it("fails a file over the limit", async () => {
      const { code, errors } = await check(
        runFileLengthCheck,
        "big.ts",
        "\n".repeat(501),
      );
      expect(code).toBe(1);
      assertStringIncludes(errors[0] ?? "", "[over-limit]: holds 501 lines");
    });

    it("passes a file between the 400-line aim and the limit", async () => {
      const { code, errors, out } = await check(
        runFileLengthCheck,
        "aim.ts",
        "\n".repeat(450),
      );
      expect(code).toBe(0);
      expect(errors).toEqual([]);
      assertArrayIncludes(out, [
        "Every source file sits at or under the 500-line limit.",
      ]);
    });

    it("reads authored shell and stylesheet files, not the frozen ones", async () => {
      Deno.mkdirSync(`${dir.path}/ui/static`, { recursive: true });
      const write = (name: string, lines: number) =>
        Deno.writeTextFileSync(`${dir.path}/${name}`, "\n".repeat(lines));
      write("authored.css", 501);
      write("ui/static/style.css", 501);
      write("ui/static/logistics-map.css", 501);
      write("run.sh", 501);
      const errors: string[] = [];
      const code = await runFileLengthCheck([dir.path], {
        log: () => {},
        logError: (line: string) => errors.push(line),
      });
      expect(code).toBe(1);
      expect(errors.slice(0, 2).map((line) => line.split(":")[0])).toEqual([
        `${dir.path}/authored.css`,
        `${dir.path}/run.sh`,
      ]);
    });
  });

  describe("ast-check registry", () => {
    const runNul = (
      roots: readonly string[],
      out: Parameters<typeof runAstCheckCli>[2],
    ) => runAstCheckCli("nul-composite-keys", roots, out);
    const expr = (name: string) => `\${${name}}`;

    it("rejects an unknown rule name with exit code 2", async () => {
      const unknown = await check(
        (roots, out) => runAstCheckCli("unknown-rule", roots, out),
        "ok.ts",
        "export const x = 1;\n",
      );
      expect(unknown.code).toBe(2);
      assertStringIncludes(unknown.errors[0] ?? "", "Unknown AST check");
    });

    it("rejects a missing rule name with exit code 2", async () => {
      const missing = await check(
        (roots, out) => runAstCheckCli(undefined, roots, out),
        "ok.ts",
        "export const x = 1;\n",
      );
      expect(missing.code).toBe(2);
      assertStringIncludes(missing.errors[0] ?? "", "(none)");
    });

    it("passes a clean tree for a registered AST rule", async () => {
      const pass = await check(
        runNul,
        "ok.ts",
        `export const x = \`${expr("1")}:${expr("2")}\`;\n`,
      );
      expect(pass.code).toBe(0);
      assertArrayIncludes(pass.out, [
        "No template literal joins values with a NUL delimiter.",
      ]);
    });

    it("fails a dirty tree for a registered AST rule", async () => {
      const fail = await check(
        runNul,
        "bad.ts",
        `export const k = (a: string, b: string) => \`${expr("a")}\\0${expr("b")}\`;\n`,
      );
      expect(fail.code).toBe(1);
      assertStringIncludes(fail.errors[0] ?? "", "[nul-composite-key]");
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
});
