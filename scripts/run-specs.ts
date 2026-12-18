#!/usr/bin/env -S deno run --allow-all
import { parseSpecArgs, specRunOptions } from "./specs/options.ts";
import { runSuiteSpecs, withTestHarness } from "./test-harness.ts";

if (import.meta.main) {
  const parsed = parseSpecArgs(Deno.args);
  const options = specRunOptions(parsed.paths, parsed.tags);
  const exitCode = await withTestHarness(async () => {
    if (parsed.coverage) {
      const { removeOldCoverageOutput } = await import("./coverage-output.ts");
      await removeOldCoverageOutput();
    }
    return await runSuiteSpecs(Boolean(parsed.coverage), options);
  });
  Deno.exit(exitCode);
}
