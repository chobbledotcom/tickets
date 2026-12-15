#!/usr/bin/env -S deno run --allow-all

/**
 * jscpd runner that prints actionable guidance when duplication is found.
 *
 * jscpd's own console report tells you *where* the duplication is, but not what
 * to do about it. This wrapper runs jscpd, filters cross-tree reports when
 * `--focus-tree` is given, names the worst duplication family, and fails on
 * any clone with a reminder of the project's zero-duplication policy.
 *
 * Usage:
 *   deno run -A scripts/cpd.ts --all
 *   deno run -A scripts/cpd.ts --config <file> [--focus-tree <dir>] [jscpd args...]
 */

import { resolve } from "node:path";
import * as v from "valibot";
import { nullIfNotFound } from "#scripts/not-found.ts";
import { projectRoot } from "#scripts/project-root.ts";
import { mapConcurrent } from "#shared/concurrency.ts";
import { ensureJscpd } from "./jscpd/install.ts";
import { type ScanOptions, scanOptions } from "./jscpd/options.ts";
import {
  CPD_SCANS,
  type CpdOutcome,
  combinedCpdExitCode,
  cpdWorkerCount,
  jscpdEnv,
  scanSpecToOptions,
} from "./jscpd/scans.ts";
import {
  describeWorstFamily,
  pairsTouchingTree,
  rankCloneFamilies,
  readClonePairs,
} from "./jscpd/worst.ts";
import { bold, red, yellow } from "./precommit/colors.ts";
import { checkTla } from "./tla-cpd.ts";

interface BufferedScan extends CpdOutcome {
  readonly isJscpd: boolean;
  readonly stderr: string;
  readonly stdout: string;
  readonly worstLines: readonly string[];
}

const decoder = new TextDecoder();
const encoder = new TextEncoder();

const FAILURE_GUIDANCE = `
${bold(red("━━━ jscpd: duplicated code found — no duplication is allowed ━━━"))}

Do NOT reach for ${bold("/* jscpd:ignore */")} to silence this. Fix the duplication:

  ${bold("1. Write a helper.")} This is the answer in ~99.999% of cases. If an
     obvious shared function jumps out, extract it and call it from both sites.

  ${bold("2. No obvious helper? Curry.")} Lift the parts that differ into
     arguments of a function that returns the specialised version, then call it
     at each site. ${yellow("Then review your work before committing")} — zoom out
     one step further. The first small curry you reach for is often not the
     best one; a larger, more holistic curry across the call sites is very
     frequently far better.

  ${bold("3. jscpd:ignore is for static data, not code.")} The configs skip
     imports and re-exports, so those never need a marker. A declaration that
     holds only static data is data, not code. This covers a list of strings
     and an object hash whose values are literals. Wrap the whole declaration
     in /* jscpd:ignore-start -- static data, not code */ and
     /* jscpd:ignore-end */. Anywhere else an ignore tag is a code smell, not a
     fix.

  ${yellow("Never restructure the code just to break the token match")} (a
     config object, a rename, reordering) while two parallel implementations
     stay standing. That hides the signal and keeps the duplication. The
     question is "how do I make these two things one thing", not "how do I
     make jscpd stop flagging this".
`;

/** The report that this scan writes, read from the config that `--config`
 * names. jscpd writes `output` from the working directory, so the report sits
 * under the project root. */
const reportPath = async (config: string): Promise<string> => {
  const { output } = v.parse(
    v.object({ output: v.string() }),
    JSON.parse(await Deno.readTextFile(config)),
  );
  return resolve(projectRoot, output, "jscpd-report.json");
};

const runJscpdScan = async (
  binary: string,
  options: ScanOptions,
  env: Record<string, string>,
): Promise<BufferedScan> => {
  const report = await reportPath(options.config);
  // A crash before jscpd writes its report must not show the last run's report.
  await nullIfNotFound(Deno.remove(report));
  const output = await new Deno.Command(binary, {
    args: options.args,
    env,
    stderr: "piped",
    stdout: "piped",
  }).output();
  const stdout = decoder.decode(output.stdout);
  const stderr = decoder.decode(output.stderr);
  const reportText = await nullIfNotFound(Deno.readTextFile(report));
  if (reportText === null) {
    return {
      code: output.code || 1,
      failed: true,
      isJscpd: true,
      stderr,
      stdout,
      worstLines: [],
    };
  }
  const rawPairs = readClonePairs(JSON.parse(reportText));
  const pairs =
    options.focusTree === undefined
      ? rawPairs
      : pairsTouchingTree(rawPairs, projectRoot, options.focusTree);
  return {
    code: output.code,
    failed: output.code !== 0 || pairs.length > 0,
    isJscpd: true,
    stderr,
    stdout,
    worstLines: describeWorstFamily(
      options.config,
      rankCloneFamilies(pairs),
      projectRoot,
    ),
  };
};

const runTlaScan = async (binary: string): Promise<BufferedScan> => {
  const outLines: string[] = [];
  const errLines: string[] = [];
  const code = await checkTla(["verification"], {
    binaryPath: binary,
    output: {
      // single-assignment-ignore: buffers TLA stdout lines during concurrent run
      log: (line) => outLines.push(line),
      // single-assignment-ignore: buffers TLA stderr lines during concurrent run
      logError: (line) => errLines.push(line),
    },
  });
  return {
    code,
    failed: code !== 0,
    isJscpd: false,
    stderr: errLines.length > 0 ? `${errLines.join("\n")}\n` : "",
    stdout: outLines.length > 0 ? `${outLines.join("\n")}\n` : "",
    worstLines: [],
  };
};

const flushOutcome = (outcome: BufferedScan): void => {
  if (outcome.stdout) Deno.stdout.writeSync(encoder.encode(outcome.stdout));
  if (outcome.stderr) Deno.stderr.writeSync(encoder.encode(outcome.stderr));
  if (outcome.worstLines.length > 0) {
    console.error(yellow(outcome.worstLines.join("\n")));
  }
};

const binary = await ensureJscpd();
const env = jscpdEnv(Deno.env.toObject());
const isAll = Deno.args.length === 1 && Deno.args[0] === "--all";
const outcomes = isAll
  ? await mapConcurrent(
      cpdWorkerCount(navigator.hardwareConcurrency),
      (run: () => Promise<BufferedScan>) => run(),
    )([
      ...CPD_SCANS.map(
        (spec) => () => runJscpdScan(binary, scanSpecToOptions(spec), env),
      ),
      () => runTlaScan(binary),
    ])
  : [await runJscpdScan(binary, scanOptions(Deno.args), env)];

for (const outcome of outcomes) flushOutcome(outcome);
if (outcomes.some((outcome) => outcome.isJscpd && outcome.failed)) {
  console.error(FAILURE_GUIDANCE);
}
Deno.exit(combinedCpdExitCode(outcomes));
