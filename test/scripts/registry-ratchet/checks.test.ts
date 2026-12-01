import { expect } from "@std/expect";
import { dirname, join } from "@std/path";
import { afterEach, beforeEach, describe, it as test } from "@std/testing/bdd";
import { commentSteRatchet } from "#scripts/check-comments/ste-run.ts";
import { doubleCastsRatchet } from "#scripts/check-double-casts/run.ts";
import { fileLengthRatchet } from "#scripts/check-file-lengths/run.ts";
import { singleAssignmentRatchet } from "#scripts/check-single-assignment/run.ts";
import { steRatchetAt } from "#scripts/check-ste/run.ts";
import { testInternalsRatchet } from "#scripts/check-test-internals/run.ts";
import {
  REGISTRIES,
  type RegistryName,
} from "#scripts/registry-ratchet/registries.ts";
import { type AnyRatchet, ratchetExit } from "#scripts/registry-ratchet/run.ts";
import { capturedCheckOutput } from "#test-utils/check-script.ts";
import { type TempPath, tempDir } from "#test-utils/files.ts";
import { mergeBaseHolding, stubRun } from "#test-utils/git-stub.ts";

/** A git that finds a merge base and reports that the branch changed no file. */
const noBranchChanges = stubRun({
  "git diff --name-status -M base": { code: 0, stdout: "" },
  "git ls-files --others --exclude-standard": { code: 0, stdout: "" },
  "git merge-base HEAD origin/main": { code: 0, stdout: "base" },
});

const F = "test/scripts/check-test-internals/fixtures";

/** The test-internals context over the fixture tree, leaving out `skipped`. */
const internals = (skipped: string) =>
  testInternalsRatchet([`${F}/tests`], {
    blackboxDir: `${F}/tests/blackbox/`,
    configPath: `${F}/aliases.json`,
    seam: [`${F}/src/app/request.ts`],
    skippedTrees: [`${F}/tests/scripts/`, skipped],
    sourceRoot: `${F}/src`,
  });

/** One registry check: the tree it passes, the tree it fails, and the rule
 * its failure names. Each builder writes its files below `root` first. */
interface CheckCase {
  clean: (root: string, write: Writer) => Promise<AnyRatchet>;
  dirty: (root: string, write: Writer) => Promise<AnyRatchet>;
  rule: string;
}

type Writer = (relative: string, body: string) => void;

/** The trees the Markdown check reads, with an empty records list. */
const steTree = (write: Writer): void => {
  write("scripts/check-ste/records.json", "{}");
  for (const tree of ["docs", "cli", "e2e-payments"]) {
    write(`${tree}/notes.txt`, "");
  }
};

const CASES: Record<RegistryName, CheckCase> = {
  "comment-ste": {
    clean: (root, write) => {
      write("src/a.ts", "// Ship this.\n");
      return commentSteRatchet(join(root, "src"));
    },
    dirty: (root, write) => {
      write("src/a.ts", "// don't ship this.\n");
      return commentSteRatchet(join(root, "src"));
    },
    rule: "[contraction]",
  },
  "double-casts": {
    clean: (root, write) => {
      write("src/a.ts", "export const x = 1;\n");
      return Promise.resolve(doubleCastsRatchet([root]));
    },
    dirty: (root, write) => {
      write("src/a.ts", "export const x = 1 as unknown as string;\n");
      return Promise.resolve(doubleCastsRatchet([root]));
    },
    rule: "[double-cast]",
  },
  "file-lengths": {
    clean: (root, write) => {
      write("src/a.ts", "\n".repeat(500));
      return Promise.resolve(fileLengthRatchet([root]));
    },
    dirty: (root, write) => {
      write("src/a.ts", "\n".repeat(501));
      return Promise.resolve(fileLengthRatchet([root]));
    },
    rule: "[over-limit]",
  },
  "single-assignment": {
    clean: (root, write) => {
      write("src/a.ts", "export const x = 1;\n");
      return Promise.resolve(singleAssignmentRatchet([root], noBranchChanges));
    },
    dirty: (root, write) => {
      write("src/a.ts", "export let x = 1;\n");
      return Promise.resolve(singleAssignmentRatchet([root], noBranchChanges));
    },
    rule: "[raised]",
  },
  ste: {
    clean: (root, write) => {
      steTree(write);
      write("README.md", "Write it.\n");
      return steRatchetAt(root);
    },
    dirty: (root, write) => {
      steTree(write);
      write("docs/guide.md", "Write it; then stop.\n");
      return steRatchetAt(root);
    },
    rule: "[semicolon]",
  },
  "test-internals": {
    clean: () => internals(`${F}/tests/`),
    dirty: () => internals(`${F}/tests/blackbox/`),
    rule: "[internal-import]",
  },
};

for (const [name, check] of Object.entries(CASES) as [
  RegistryName,
  CheckCase,
][]) {
  describe(`the ${name} check through the registry shell`, () => {
    let dir: TempPath;
    const output = capturedCheckOutput();
    const registry = REGISTRIES[name].file;

    beforeEach(() => {
      dir = tempDir();
      output.lines.length = 0;
    });

    afterEach(() => {
      dir.dispose();
    });

    const write: Writer = (relative, body) => {
      const path = join(dir.path, relative);
      Deno.mkdirSync(dirname(path), { recursive: true });
      Deno.writeTextFileSync(path, body);
    };

    const recorded = (state: unknown): void =>
      write(registry, `${JSON.stringify(state, null, 2)}\n`);

    /** Run the check with `args`, against a merge base that holds
     * `baseText` as the registry, or no registry. */
    const exit = (
      ratchet: AnyRatchet,
      args: readonly string[],
      baseText?: string,
    ): Promise<number> =>
      ratchetExit(name, ratchet, {
        args,
        output,
        root: dir.path,
        run: mergeBaseHolding(registry, baseText),
      });

    /** Run the check over the tree `build` writes, against an empty
     * registry. */
    const againstEmpty = async (build: CheckCase["clean"]): Promise<number> => {
      recorded({});
      return await exit(await build(dir.path, write), []);
    };

    test("passes a clean tree with an empty registry", async () => {
      expect(await againstEmpty(check.clean)).toBe(0);
      expect(output.lines.length).toBe(2);
    });

    test("fails a finding that the registry does not hold", async () => {
      expect(await againstEmpty(check.dirty)).toBe(1);
      expect(output.lines.some((line) => line.includes(check.rule))).toBe(true);
    });

    test("--update refuses to record a finding the registry does not hold", async () => {
      recorded({});
      const ratchet = await check.dirty(dir.path, write);
      expect(await exit(ratchet, ["--update"])).toBe(1);
      expect(
        JSON.parse(Deno.readTextFileSync(join(dir.path, registry))),
      ).toEqual({});
    });

    test("passes a held finding that the merge base also holds", async () => {
      const ratchet = await check.dirty(dir.path, write);
      const held = await ratchet.fresh();
      recorded(held);
      expect(await exit(ratchet, [], JSON.stringify(held))).toBe(0);
    });

    test("fails a held finding that a hand edit added against the merge base", async () => {
      const ratchet = await check.dirty(dir.path, write);
      recorded(await ratchet.fresh());
      expect(await exit(ratchet, [], "{}")).toBe(1);
      expect(output.lines.at(-1)).toContain(`1 ${name}-ratchet issue(s)`);
    });
  });
}
