#!/usr/bin/env -S deno run --allow-all

/**
 * Full test runner: builds static assets and starts stripe-mock (via the
 * shared test harness), runs the whole suite, and—with --coverage—enforces
 * 100% line and branch coverage. Generated static assets are cleaned up by the
 * harness once the run completes.
 */

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { escapeRegExp } from "#shared/regexp.ts";
import { findCoverageFailures, printCoverageReport } from "./coverage-check.ts";
import { COVERAGE_OUTPUT_DIR } from "./coverage-output.ts";
import { splitFlagValues } from "./flag-values.ts";
import { extractNameFilter } from "./name-filter.ts";
import { denoCommand } from "./process.ts";
import { projectRoot } from "./project-root.ts";
import { readSlowTestsReport } from "./test-durations.ts";
import { parseShard } from "./test-groups.ts";
import { runSuiteWithHarness } from "./test-harness.ts";

const SRC_COVERAGE_INCLUDE = `^${escapeRegExp(
  pathToFileURL(join(projectRoot, "src")).href.replace(/\/$/, ""),
)}/`;

const coverageCommand = (
  extraArgs: string[],
  io: Partial<Deno.CommandOptions>,
): Deno.Command =>
  denoCommand(
    [
      "coverage",
      `--include=${SRC_COVERAGE_INCLUDE}`,
      COVERAGE_OUTPUT_DIR,
      ...extraArgs,
    ],
    {
      cwd: projectRoot,
      stderr: "inherit",
      ...io,
    },
  );

/** Print the coverage table, parse lcov, and enforce 100% line and branch
 *  coverage. */
const checkCoverage = async (): Promise<void> => {
  console.log("\nChecking coverage...");

  if (!Deno.env.get("CI")) {
    const tableCmd = coverageCommand([], {
      stdin: "inherit",
      stdout: "inherit",
    });
    await tableCmd.output();
  }

  const lcovCmd = coverageCommand(["--lcov"], { stdout: "piped" });
  const lcovResult = await lcovCmd.output();
  const lcov = new TextDecoder().decode(lcovResult.stdout);

  if ((await printCoverageReport(findCoverageFailures(lcov))) !== 0) {
    Deno.exit(1);
  }
};

/** Main: run the whole suite inside the harness, then enforce coverage */
const main = async (): Promise<void> => {
  const { args: afterFilter, nameFilter } = extractNameFilter(Deno.args);
  const { rest: args, values: shardValues } = splitFlagValues(
    afterFilter,
    "--shard",
  );
  if (shardValues.includes(undefined)) {
    throw new Error("--shard needs a value such as 1/4");
  }
  if (args.includes("--check-coverage-only")) {
    await checkCoverage();
    Deno.exit(0);
  }
  const shardSpec = (shardValues as string[]).at(-1);
  const shard = shardSpec === undefined ? undefined : parseShard(shardSpec);
  const useCoverage = args.includes("--coverage");
  const skipSpecs = args.includes("--skip-specs");
  const skipCoverageCheck = args.includes("--skip-coverage-check");
  const exitCode = await runSuiteWithHarness(
    useCoverage,
    nameFilter,
    skipSpecs,
    shard,
  );

  if (exitCode !== 0) Deno.exit(exitCode);
  if (useCoverage && !skipCoverageCheck) await checkCoverage();
  const slowTestsReport = await readSlowTestsReport();
  if (slowTestsReport) console.log(slowTestsReport);
  Deno.exit(0);
};

main();
