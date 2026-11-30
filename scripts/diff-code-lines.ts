#!/usr/bin/env -S deno run --allow-env --allow-run=git --allow-read
/**
 * Count the changed lines and the changed code tokens of a branch's diff, by
 * area (src / test / other). The line table splits real code from imports,
 * comments and blank lines. The token count diffs each changed file token by
 * token, so a change of layout alone counts nothing. The work lives in
 * ./diff-code-report.ts; this shell only gives it Git and prints.
 *
 * Usage:
 *   deno task diff-code-lines [baseRef]
 *
 * `baseRef` defaults to `origin/main`; the diff is `baseRef...HEAD` (the
 * branch's own changes since it forked, ignoring later commits on the base).
 */

import { diffCodeReport } from "./diff-code-report.ts";
import { type RunCommand, runCommand } from "./precommit/git.ts";

const path = Deno.env.get("PATH");
if (path === undefined) throw new Error("PATH is required to run Git");

/** Git with only PATH from the environment, so local config like an external
 *  diff tool cannot change the text this script parses. */
const runWithPath: RunCommand = (cmd) =>
  runCommand(cmd, { clearEnv: true, env: { PATH: path } });

const base = Deno.args[0] ?? "origin/main";
console.log(await diffCodeReport(runWithPath, base));
