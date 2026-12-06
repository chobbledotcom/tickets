import { assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, beforeEach, describe, it as test } from "@std/testing/bdd";
import { runAliasExportCheck } from "#scripts/check-alias-exports/run.ts";
import { runDoubleCastsCheck } from "#scripts/check-double-casts/run.ts";
import { runEmptyCatchCheck } from "#scripts/check-empty-catch/run.ts";
import { fileLengthRatchet } from "#scripts/check-file-lengths/run.ts";
import { countsByPath, countsRose } from "#scripts/check-runner.ts";
import { type TempPath, tempDir } from "#test-utils/files.ts";

describe("the counts a check ratchets on", () => {
  test("counts findings per path and leaves paths without findings out", () => {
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

  describe("alias exports", () => {
    test("fails naming the export that renames an import", async () => {
      const { code, errors, out } = await check(
        runAliasExportCheck,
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

    test("passes a tree with no alias export", async () => {
      const { code, errors, out } = await check(
        runAliasExportCheck,
        "plain.ts",
        "export const total = 3;\n",
      );
      expect(code).toBe(0);
      expect(errors).toEqual([]);
      assertArrayIncludes(out, ["Every exported name says what it names."]);
    });
  });

  describe("empty catch", () => {
    test("fails naming the catch that says nothing", async () => {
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

    test("passes a tree whose catches explain themselves", async () => {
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
    test("fails naming the cast through unknown", async () => {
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

    test("passes a tree with no cast through unknown", async () => {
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
    test("fails a file over the limit with no entry", async () => {
      const { code, errors } = await check(
        (roots, output) => fileLengthRatchet(roots).run({}, output),
        "big.ts",
        "\n".repeat(501),
      );
      expect(code).toBe(1);
      assertStringIncludes(errors[0] ?? "", "[over-limit]: holds 501 lines");
    });

    test("passes a file between the 400-line aim and the limit", async () => {
      const { code, errors, out } = await check(
        (roots, output) => fileLengthRatchet(roots).run({}, output),
        "aim.ts",
        "\n".repeat(450),
      );
      expect(code).toBe(0);
      expect(errors).toEqual([]);
      assertArrayIncludes(out, [
        "Every source file sits at or under the limit its list holds it to.",
      ]);
    });

    test("passes a file over the limit at its recorded count", async () => {
      const { code } = await check(
        (roots, output) =>
          fileLengthRatchet(roots).run(
            { [`${dir.path}/src/big.ts`]: 501 },
            output,
          ),
        "big.ts",
        "\n".repeat(501),
      );
      expect(code).toBe(0);
    });

    test("lists every file over the limit with its current count", async () => {
      Deno.mkdirSync(`${dir.path}/src`);
      Deno.writeTextFileSync(`${dir.path}/src/big.ts`, "\n".repeat(501));
      Deno.writeTextFileSync(`${dir.path}/src/small.ts`, "\n");
      const over = await fileLengthRatchet([dir.path]).fresh();
      expect(over).toEqual({ [`${dir.path}/src/big.ts`]: 501 });
    });

    test("reads authored shell and stylesheet files, not the frozen ones", async () => {
      Deno.mkdirSync(`${dir.path}/ui/static`, { recursive: true });
      const write = (name: string, lines: number) =>
        Deno.writeTextFileSync(`${dir.path}/${name}`, "\n".repeat(lines));
      write("authored.css", 501);
      write("ui/static/style.css", 501);
      write("ui/static/logistics-map.css", 501);
      write("run.sh", 501);
      const over = await fileLengthRatchet([dir.path]).fresh();
      expect(Object.keys(over)).toEqual([
        `${dir.path}/authored.css`,
        `${dir.path}/run.sh`,
      ]);
    });

    test("fails an accepted entry whose file is gone, asking for deletion", async () => {
      Deno.mkdirSync(`${dir.path}/src`);
      Deno.writeTextFileSync(`${dir.path}/src/kept.ts`, "\n");
      const errors: string[] = [];
      const code = await fileLengthRatchet([dir.path]).run(
        { [`${dir.path}/src/gone.ts`]: 500 },
        {
          log: () => {},
          logError: (line: string) => errors.push(line),
        },
      );
      expect(code).toBe(1);
      assertStringIncludes(
        errors[0] ?? "",
        `${dir.path}/src/gone.ts [stale-entry]`,
      );
      assertStringIncludes(errors[0] ?? "", "delete the entry");
      assertStringIncludes(errors[1] ?? "", "1 file-length issue(s) found");
    });
  });
});

describe("countsRose", () => {
  test("answers yes only for a rise, missing keys included", () => {
    expect(countsRose({ "a.md": 2 }, { "a.md": 2 })).toBe(false);
    expect(countsRose({ "a.md": 2 }, { "a.md": 1 })).toBe(false);
    expect(countsRose({ "a.md": 2 }, { "a.md": 3 })).toBe(true);
    expect(countsRose({}, { "new.md": 1 })).toBe(true);
    expect(countsRose({ "a.md": 2 }, {})).toBe(false);
  });
});
