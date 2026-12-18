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
import { removeIfPresent } from "#scripts/cleanup.ts";
import { collectItemsAsync } from "#scripts/fp.ts";
import { readTextFileOrNull } from "#scripts/not-found.ts";
import { captureOutput } from "#scripts/process.ts";
import { projectRoot } from "#scripts/project-root.ts";
import { readParsedJson } from "#scripts/read-json.ts";
import { mapConcurrent } from "#shared/concurrency.ts";
import { ensureJscpd } from "./jscpd/install.ts";
import { cpdRunMode, type ScanOptions } from "./jscpd/options.ts";
import {
  type BufferedScan,
  CPD_SCANS,
  combinedCpdExitCode,
  cpdWorkerCount,
  errorScanOutcome,
  jscpdEnv,
  parseJscpdOutput,
  scanSpecToOptions,
  writeAllSync,
} from "./jscpd/scans.ts";
import { bold, red, yellow } from "./precommit/colors.ts";
import { checkTla } from "./tla-cpd.ts";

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
  const { output } = await readParsedJson(
    config,
    v.object({ output: v.string() }),
  );
  return resolve(projectRoot, output, "jscpd-report.json");
};

const runJscpdScan = async (
  binary: string,
  options: ScanOptions,
  env: Record<string, string>,
): Promise<BufferedScan> => {
  try {
    const report = await reportPath(options.config);
    // A crash before jscpd writes its report must not show the last run's report.
    await removeIfPresent(report);
    const output = await captureOutput(
      new Deno.Command(binary, {
        args: options.args,
        env,
        stderr: "piped",
        stdout: "piped",
      }),
    );
    const reportText = await readTextFileOrNull(report);
    return parseJscpdOutput(options, report, output, reportText, projectRoot);
  } catch (error) {
    // Keep mapConcurrent settling so sibling scans finish and flush output.
    return errorScanOutcome(options.config, error);
  }
};

const linesText = (lines: readonly string[]): string =>
  lines.length > 0 ? `${lines.join("\n")}\n` : "";

const runTlaScan = async (binary: string): Promise<BufferedScan> => {
  const {
    items: outLines,
    result: { items: errLines, result: outcome },
  } = await collectItemsAsync<
    string,
    { items: string[]; result: { code: number } | { error: unknown } }
  >((log) =>
    collectItemsAsync<string, { code: number } | { error: unknown }>(
      async (logError) => {
        try {
          const code = await checkTla(["verification"], {
            binaryPath: binary,
            output: { log, logError },
          });
          return { code };
        } catch (error) {
          // Keep mapConcurrent settling so sibling scans finish and flush output.
          return { error };
        }
      },
    ),
  );
  const stdout = linesText(outLines);
  const stderr = linesText(errLines);
  if ("error" in outcome) {
    return errorScanOutcome("tla-cpd", outcome.error, { stderr, stdout });
  }
  return {
    code: outcome.code,
    failed: outcome.code !== 0,
    hasDuplication: false,
    stderr,
    stdout,
    worstLines: [],
  };
};

const flushOutcome = (outcome: BufferedScan): void => {
  if (outcome.stdout) writeAllSync(Deno.stdout, encoder.encode(outcome.stdout));
  if (outcome.stderr) writeAllSync(Deno.stderr, encoder.encode(outcome.stderr));
  if (outcome.worstLines.length > 0) {
    console.error(yellow(outcome.worstLines.join("\n")));
  }
};

const mode = cpdRunMode(Deno.args);
const binary = await ensureJscpd();
const env = jscpdEnv(Deno.env.toObject());
const outcomes =
  mode.kind === "all"
    ? await mapConcurrent(
        cpdWorkerCount(navigator.hardwareConcurrency),
        (run: () => Promise<BufferedScan>) => run(),
      )([
        ...CPD_SCANS.map(
          (spec) => () => runJscpdScan(binary, scanSpecToOptions(spec), env),
        ),
        () => runTlaScan(binary),
      ])
    : [await runJscpdScan(binary, mode.options, env)];

for (const outcome of outcomes) flushOutcome(outcome);
if (outcomes.some((outcome) => outcome.hasDuplication)) {
  console.error(FAILURE_GUIDANCE);
}
Deno.exit(combinedCpdExitCode(outcomes));
