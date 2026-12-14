import { bracket } from "#fp";
import {
  worktreeArgs,
  worktreeRemoveArgs,
} from "#scripts/check-merged-tree/plan.ts";
import { removeIfPresent, withCleanup } from "#scripts/cleanup.ts";
import {
  commandValue,
  type RunCommand,
  runGit,
  verifyRef,
} from "#scripts/precommit/git.ts";
import { removeTree } from "#scripts/process.ts";
import { type Counters, counterNames, readCounters } from "./counters.ts";

interface Dependencies {
  check(cwd: string): {
    stderr: ReadableStream<Uint8Array>;
    status: Promise<{ success: boolean }>;
  };
  run: RunCommand;
}

/** Only these messages can enter the summary. Git and compiler errors can contain PR text. */
class Unavailable extends Error {}

const revision = (sha: string | undefined): string => {
  if (!sha || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(sha)) {
    throw new Unavailable(
      "Git must resolve HEAD and the merge base. Fetch the base history first.",
    );
  }
  return sha;
};

const worktree = async (run: RunCommand, args: string[]): Promise<void> => {
  if (!(await runGit(run, args)).success) {
    throw new Unavailable(
      "Git could not create or remove a temporary worktree.",
    );
  }
};

const measure = async (deps: Dependencies, cwd: string): Promise<Counters> => {
  const child = deps.check(cwd);
  const [status, counters] = await Promise.all([
    child.status,
    readCounters(child.stderr),
  ]);
  if (!status.success) throw new Unavailable("The Deno check failed.");
  if (!counters)
    throw new Unavailable("Deno did not report one complete set of counters.");
  return counters;
};

// Each new path gives Deno a distinct cache key, even for the same commit.
const withDirectory = bracket(
  () => Deno.makeTempDir({ prefix: "typecheck-cost-" }),
  (path) => removeIfPresent(path, removeTree),
);

const snapshot = (deps: Dependencies, sha: string): Promise<Counters> =>
  withDirectory(async (path) => {
    await worktree(deps.run, worktreeArgs(path, sha));
    return withCleanup(
      () => measure(deps, path),
      [() => worktree(deps.run, worktreeRemoveArgs(path))],
    );
  });

const row = (name: keyof Counters, before: number, after: number): string => {
  const delta = after - before;
  const sign = delta > 0 ? "+" : "";
  const percent = ((delta * 100) / before).toFixed(2);
  const flag = delta >= before / 20 ? " **Review** " : " ";
  return `| ${name} | ${before} | ${after} | ${sign}${delta} | ${sign}${percent}% |${flag}|`;
};

const compare = async (
  args: readonly string[],
  deps: Dependencies,
): Promise<string> => {
  const [ref = "origin/main"] = args;
  if (args.length > 1 || !ref || ref.startsWith("-")) {
    throw new Unavailable("Use `deno task typecheck:cost [base-ref]`.");
  }
  const head = revision(await verifyRef(deps.run, "HEAD"));
  const base = revision(
    await commandValue(deps.run, ["merge-base", "--", head, ref]),
  );
  const before = await snapshot(deps, base);
  const after = await snapshot(deps, head);
  return [
    `Merge base \`${base}\` → HEAD \`${head}\``,
    "",
    "| Counter | Merge base | HEAD | Delta | Change | Advisory |",
    "| --- | ---: | ---: | ---: | ---: | --- |",
    ...counterNames.map((name) => row(name, before[name], after[name])),
    "",
    "Advisory only. Review each increase of 5% or more.",
  ].join("\n");
};

export const typecheckCost = async (
  args: readonly string[],
  deps: Dependencies,
) => {
  const title = `## Typecheck cost (Deno ${Deno.version.deno})\n\n`;
  try {
    return { code: 0, markdown: title + (await compare(args, deps)) };
  } catch (error) {
    const reason =
      error instanceof Unavailable ? error.message : "The measurement failed.";
    return { code: 1, markdown: `${title}**Unavailable.** ${reason}` };
  }
};
