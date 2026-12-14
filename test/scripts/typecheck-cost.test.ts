import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { readCounters } from "#scripts/typecheck-cost/counters.ts";
import { typecheckCost } from "#scripts/typecheck-cost/run.ts";
import { requireValue } from "#shared/required-value.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { stubRun } from "#test-utils/git-stub.ts";

const HEADER = "DEBUG RS - deno::type_checker:589 - Compilation statistics:";
const CACHE =
  "DEBUG RS - deno::type_checker:495 - Already type checked file:///pr";
const BEFORE = `${HEADER}
  Files: 100
  Nodes: 4851120
  Identifiers: 1557859
  Symbols: 10000
  Types: 200
  Instantiations: 1000
  Parse time: 3536

DEBUG RS - deno::module_loader:262 - Prepared module load.`;
const AFTER = `${HEADER}
  Files: 100
  Symbols: 10499
  Types: 210
  Instantiations: 800`;
const PRIVATE = "<details>private PR text</details>";

const encoder = new TextEncoder();
const stream = (...parts: string[]) =>
  ReadableStream.from(parts.map((part) => encoder.encode(part)));

describe("Deno compilation statistics", () => {
  it("reads a split header and decimal across chunks and flushes the last line", async () => {
    const log = AFTER.replaceAll("\n", "\r\n");
    const start = log.indexOf("Symbols");
    const input = stream(
      `  Types: 99\n${log.slice(0, 10)}`,
      log.slice(10, start),
      log.slice(start, -1),
      log.slice(-1),
    );
    expect(await readCounters(input)).toEqual({
      Files: 100,
      Instantiations: 800,
      Symbols: 10499,
      Types: 210,
    });
  });

  it("rejects missing, duplicate, cached and unrelated counters", async () => {
    for (const log of [
      "",
      CACHE,
      `${BEFORE}\n${CACHE}`,
      AFTER.replace(HEADER, ""),
      AFTER.replace("  Types: 210\n", ""),
      AFTER.replace("  Types:", "\n  Types:"),
      `${AFTER}\n  Types: 210`,
      `${BEFORE}\n${AFTER}`,
    ]) {
      expect(await readCounters(stream(log))).toBeNull();
    }
  });

  it("rejects a malformed, zero or unsafe count instead of a partial number", async () => {
    for (const value of [
      "",
      "-2",
      "0",
      "1e3",
      "3.5",
      "2|3",
      "9007199254740992",
    ]) {
      expect(
        await readCounters(stream(AFTER.replace("210", value))),
      ).toBeNull();
    }
  });
});

const HEAD = "f".repeat(40);
const BASE = "a".repeat(40);
const failed = { code: 128, stderr: PRIVATE, stdout: "", success: false };
const ok = { code: 0, stderr: "", stdout: "", success: true };

const git = ({
  ref = "origin/main",
  head = HEAD,
  base = BASE,
  fail = "",
} = {}) => {
  const refs = stubRun({
    "git rev-parse --verify HEAD": { code: 0, stdout: `${head}\n` },
    [`git merge-base -- ${head} ${ref}`]: { code: 0, stdout: `${base}\n` },
  });
  return spy((command: string[]) => {
    if (command.includes(fail)) return Promise.resolve(failed);
    return command[1] === "worktree" ? Promise.resolve(ok) : refs(command);
  });
};

const compile = (log: string, success = true) => ({
  status: Promise.resolve({ success }),
  stderr: stream(`${PRIVATE}\n`, log),
});

const unavailable = (reason: string) => ({
  code: 1,
  markdown: `## Typecheck cost (Deno ${Deno.version.deno})\n\n**Unavailable.** ${reason}`,
});

const firstWorktree = (calls: readonly { args: [string[]] }[]) =>
  requireValue(calls[2]?.args[0][4], "Git did not receive a worktree path.");

const expectRemoved = async (path: string) => {
  await expect(Deno.stat(path)).rejects.toThrow(Deno.errors.NotFound);
};

describe("typecheck:cost", () => {
  it("compares committed revisions in order and flags 5% but not 4.99%", async () => {
    const run = git();
    const check = spy((_path: string) => {
      const add = run.calls.at(-1)?.args[0];
      return compile(add?.includes(BASE) ? BEFORE : AFTER);
    });
    const result = await typecheckCost([], { check, run });
    expect(result.code).toBe(0);
    expectIncludesAll(result.markdown, [
      `Deno ${Deno.version.deno}`,
      `Merge base \`${BASE}\``,
      `HEAD \`${HEAD}\``,
      "| Files | 100 | 100 | 0 | 0.00% | |",
      "| Symbols | 10000 | 10499 | +499 | +4.99% | |",
      "| Types | 200 | 210 | +10 | +5.00% | **Review** |",
      "| Instantiations | 1000 | 800 | -200 | -20.00% | |",
      "Advisory only. Review each increase of 5% or more.",
    ]);
    expect(result.markdown).not.toContain(PRIVATE);
    const [base, head] = check.calls.map(({ args }) => args[0]);
    expect(base).not.toBe(head);
    expect(run.calls.slice(2).map(({ args }) => args[0])).toEqual([
      ["git", "worktree", "add", "--detach", base, BASE],
      ["git", "worktree", "remove", "--force", base],
      ["git", "worktree", "add", "--detach", head, HEAD],
      ["git", "worktree", "remove", "--force", head],
    ]);
  });

  it("keeps concurrent reports separate and removes all four directories", async () => {
    const check = spy((_path: string) => compile(BEFORE));
    const reports = await Promise.all(
      ["topic", "other"].map((ref) =>
        typecheckCost([ref], { check, run: git({ ref }) }),
      ),
    );
    expect(reports.map(({ code }) => code)).toEqual([0, 0]);
    const paths = new Set(check.calls.map(({ args }) => args[0]));
    expect(paths.size).toBe(4);
    for (const path of paths) await expectRemoved(path);
  });

  it("does not start a check for a bad ref, missing history or unsafe revision", async () => {
    const check = spy(() => compile(BEFORE));
    for (const run of [
      git({ head: PRIVATE }),
      git({ base: PRIVATE }),
      git({ fail: "merge-base" }),
    ]) {
      expect(await typecheckCost([], { check, run })).toEqual(
        unavailable(
          "Git must resolve HEAD and the merge base. Fetch the base history first.",
        ),
      );
    }
    for (const args of [["--all"], ["one", "two"], [""]]) {
      expect(await typecheckCost(args, { check, run: git() })).toEqual(
        unavailable("Use `deno task typecheck:cost [base-ref]`."),
      );
    }
    expect(check.calls).toEqual([]);
  });

  it("cleans up and withholds the comparison when a check fails or has no counts", async () => {
    for (const [check, reason] of [
      [() => compile(BEFORE, false), "The Deno check failed."],
      [
        () => compile(CACHE),
        "Deno did not report one complete set of counters.",
      ],
      [
        () => {
          throw new Error(PRIVATE);
        },
        "The measurement failed.",
      ],
    ] as const) {
      const run = git();
      expect(await typecheckCost([], { check, run })).toEqual(
        unavailable(reason),
      );
      const path = firstWorktree(run.calls);
      expect(run.calls.at(-1)?.args[0]).toEqual([
        "git",
        "worktree",
        "remove",
        "--force",
        path,
      ]);
      await expectRemoved(path);
    }
  });

  it("deletes the temporary directory when Git cannot add or remove a worktree", async () => {
    for (const fail of ["add", "remove"]) {
      const run = git({ fail });
      const result = await typecheckCost([], {
        check: () => compile(BEFORE),
        run,
      });
      expect(result).toEqual(
        unavailable("Git could not create or remove a temporary worktree."),
      );
      await expectRemoved(firstWorktree(run.calls));
    }
  });
});
