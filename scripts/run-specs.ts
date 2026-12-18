#!/usr/bin/env -S deno run --allow-all
import { parseSpecArgs, specRunOptions } from "./specs/options.ts";
import { runSuiteSpecs, withTestHarness } from "./test-harness.ts";

if (import.meta.main) {
  const parsed = parseSpecArgs(Deno.args);
  const baseOptions = {
    ...specRunOptions(parsed.paths, parsed.tags),
    ...(parsed.reports === undefined ? {} : { reports: parsed.reports }),
  };
  const run = async (): Promise<number> => {
    if (parsed.coverage) {
      const { removeOldCoverageOutput } = await import("./coverage-output.ts");
      await removeOldCoverageOutput();
      return await runSuiteSpecs(true, baseOptions);
    }
    return await runSuiteSpecs(false, {
      ...baseOptions,
      ...(parsed.failFast ? { failFast: true } : {}),
    });
  };
  const exitCode =
    parsed.harness === false ? await run() : await withTestHarness(run);
  Deno.exit(exitCode);
}
