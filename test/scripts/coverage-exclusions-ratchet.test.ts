import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  EXCLUSIONS_PATH,
  RATCHET_GUIDE,
} from "#scripts/check-coverage-exclusions/exclusion-ratchet.ts";
import { ratchetExit } from "#scripts/check-coverage-exclusions/ratchet-run.ts";
import { capturedCheckOutput } from "#test-utils/check-script.ts";
import { gitShow, holds, lsTree, stubRun } from "#test-utils/git-stub.ts";

const module = (entries: string[]): string =>
  `${entries.map((entry) => `  "${entry}",`).join("\n")}\n`;

describe("ratchetExit", () => {
  const HIDDEN_HEAD = [
    "export const COVERAGE_EXCLUSIONS = [",
    '  "src/a.ts",',
    '  "src/b.ts", /* hidden from the line parser */',
    "];",
    "",
  ].join("\n");
  const HIDDEN_RUNTIME = ["src/a.ts", "src/b.ts"];

  const MISSING_MAIN = stubRun({
    "git merge-base HEAD origin/main": {
      code: 128,
      stderr: "fatal: not a valid revision",
      stdout: "",
    },
  });

  /** Run the ratchet over `head` against a base that holds `base`, with
   * `runtime` as the array the gate imports and the report lines collected
   * for the assertions. */
  const exitFor = async (
    head: string[],
    base: string[],
    runtime: readonly string[] = head,
  ): Promise<{ code: number; lines: string[] }> => {
    const output = capturedCheckOutput();
    const run = stubRun({
      "git merge-base HEAD origin/main": { code: 0, stdout: "base123" },
      [lsTree("base123", EXCLUSIONS_PATH)]: holds(EXCLUSIONS_PATH),
      [gitShow("base123", EXCLUSIONS_PATH)]: {
        code: 0,
        stdout: module(base),
      },
    });
    return {
      code: await ratchetExit(run, module(head), runtime, output),
      lines: output.lines,
    };
  };

  it("exits 0 and reports nothing added on a clean list", async () => {
    const { code, lines } = await exitFor(["src/a.ts"], ["src/a.ts"]);
    expect(code).toBe(0);
    expect(lines).toEqual([
      "The coverage exclusion list adds nothing against origin/main.",
    ]);
  });

  it("exits 1 and names each added entry", async () => {
    const { code, lines } = await exitFor(
      ["src/a.ts", "src/new.ts"],
      ["src/a.ts"],
    );
    expect(code).toBe(1);
    assertStringIncludes(lines.join("\n"), "src/new.ts");
    assertStringIncludes(lines.join("\n"), RATCHET_GUIDE);
  });

  it("treats a missing merge-base exclusions file as an empty list", async () => {
    const run = stubRun({
      "git merge-base HEAD origin/main": { code: 0, stdout: "base123" },
      [lsTree("base123", EXCLUSIONS_PATH)]: { code: 0, stdout: "" },
    });
    expect(
      await ratchetExit(
        run,
        module(["src/new.ts"]),
        ["src/new.ts"],
        capturedCheckOutput(),
      ),
    ).toBe(1);
  });

  it("fails loudly when an entry hides from the parser", async () => {
    const run = stubRun({
      "git merge-base HEAD origin/main": { code: 0, stdout: "base123" },
      [gitShow("base123", EXCLUSIONS_PATH)]: {
        code: 0,
        stdout: module(["src/a.ts"]),
      },
    });
    await expect(
      ratchetExit(run, HIDDEN_HEAD, HIDDEN_RUNTIME, capturedCheckOutput()),
    ).rejects.toThrow(/could not read 1 exclusion entries.*src\/b\.ts/s);
  });

  it("fails loudly when origin/main is missing", async () => {
    await expect(
      ratchetExit(MISSING_MAIN, module([]), [], capturedCheckOutput()),
    ).rejects.toThrow(/git fetch origin main/);
  });

  it("names the missing origin/main before a hidden entry", async () => {
    await expect(
      ratchetExit(
        MISSING_MAIN,
        HIDDEN_HEAD,
        HIDDEN_RUNTIME,
        capturedCheckOutput(),
      ),
    ).rejects.toThrow(/git fetch origin main/);
  });
});
