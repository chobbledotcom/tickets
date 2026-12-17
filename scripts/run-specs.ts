#!/usr/bin/env -S deno run --allow-all
import { removeOldCoverageOutput } from "./coverage-output.ts";
import { runSpecsWithCoverage } from "./specs/coverage-run.ts";
import { parseSpecArgs, specRunOptions } from "./specs/options.ts";
import { runSpecs } from "./specs/run.ts";
import { withTestHarness } from "./test-harness.ts";

if (import.meta.main) {
  const parsed = parseSpecArgs(Deno.args);
  const options = specRunOptions(parsed.paths, parsed.tags);
  const result = await withTestHarness(async () => {
    if (!parsed.coverage) return await runSpecs(options);
    await removeOldCoverageOutput();
    return await runSpecsWithCoverage(options);
  });
  Deno.exit(result.success ? 0 : 1);
}
