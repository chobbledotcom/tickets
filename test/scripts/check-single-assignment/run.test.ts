import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { singleAssignmentRatchet } from "#scripts/check-single-assignment/run.ts";
import type { RunCommand } from "#scripts/precommit/git.ts";
import { checkScriptRun } from "#test-utils/check-script.ts";

/** What the fake git answers for the two commands the check reads. */
interface GitAnswers {
  diff: string;
  diffFails?: boolean;
  untracked: string;
}

const NO_CHANGES: GitAnswers = { diff: "", untracked: "" };

/** A git runner that answers from `answers` and never starts a process. */
const fakeGit =
  (answers: GitAnswers): RunCommand =>
  (cmd) => {
    const [, subcommand] = cmd;
    const reply = (stdout: string, success = true) =>
      Promise.resolve({
        code: success ? 0 : 1,
        stderr: success ? "" : "fatal: no diff",
        stdout,
        success,
      });
    if (subcommand === "merge-base") return reply("base123\n");
    if (subcommand === "diff") return reply(answers.diff, !answers.diffFails);
    if (subcommand === "ls-files") return reply(answers.untracked);
    throw new Error(`The fake git does not answer: ${cmd.join(" ")}`);
  };

describe("check-single-assignment run", () => {
  const tree = checkScriptRun();

  /** The ratchet over a `src` tree that holds one `let` and a `test` tree
   * that holds none, and the two roots that name them. */
  const fixture = async (answers: GitAnswers = NO_CHANGES) => {
    await tree.write("src/a.ts", "let a = 1;\nconst b = 2;\n");
    await tree.write("test/a.test.ts", "const c = 3;\n");
    const src = `${tree.path}/src`;
    const tests = `${tree.path}/test`;
    return {
      ratchet: singleAssignmentRatchet([src, tests], fakeGit(answers)),
      record: (srcCount: number, testCount: number) => ({
        [src]: srcCount,
        [tests]: testCount,
      }),
      src,
      tests,
    };
  };

  test("counts the unmarked sites of each tree as the fresh record", async () => {
    const { ratchet, record } = await fixture();
    expect(await ratchet.fresh()).toEqual(record(1, 0));
  });

  test("passes when every tree sits at its record", async () => {
    const { ratchet, record } = await fixture();
    expect(await ratchet.run(record(1, 0), tree.output)).toBe(0);
    expect(tree.errors).toEqual([]);
    expect(tree.logs).toEqual([
      "No source tree holds more unmarked mutation sites than its recorded count.",
    ]);
  });

  test("fails a tree above its record and names the changed file's site", async () => {
    const { ratchet, record, src } = await fixture({
      diff: `M\t${tree.path}/src/a.ts\n`,
      untracked: "",
    });
    expect(await ratchet.run(record(0, 0), tree.output)).toBe(1);
    expect(tree.errors[0]).toContain(
      `${src} [raised]: holds 1 unmarked site(s)`,
    );
    expect(tree.errors[1]).toContain(`${src}/a.ts:1 [let-declaration]`);
  });

  test("fails an untracked file that holds a site as a new file", async () => {
    const { ratchet, record, tests } = await fixture({
      diff: "",
      untracked: `${tree.path}/test/new.test.ts\n`,
    });
    await tree.write("test/new.test.ts", "xs.push(1);\n");
    expect(await ratchet.run(record(1, 5), tree.output)).toBe(1);
    expect(tree.errors[0]).toContain(`${tests} [improved]`);
    expect(tree.errors[1]).toContain(`${tests}/new.test.ts:1 [new-file]`);
  });

  test("throws when git cannot list the changed files", async () => {
    const { ratchet, record } = await fixture({
      diff: "",
      diffFails: true,
      untracked: "",
    });
    await expect(ratchet.run(record(1, 0), tree.output)).rejects.toThrow(
      "fatal: no diff",
    );
  });
});
