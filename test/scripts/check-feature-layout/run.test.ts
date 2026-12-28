import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  runFeatureLayoutCheck,
  SOURCE_DIR,
} from "#scripts/check-feature-layout/run.ts";
import { checkScriptRun } from "#test-utils/check-script.ts";

describe("runFeatureLayoutCheck", () => {
  const run = checkScriptRun();

  it("passes a clean tree and reports what it checked", async () => {
    await run.write(
      "src/features/holidays/api-routes.ts",
      "export const apiHandlers = {};\n",
    );
    expect(await runFeatureLayoutCheck(`${run.path}/src`, run.output)).toBe(0);
    expect(run.logs).toEqual([
      `Every feature folder in ${run.path}/src/features/ uses standard entry filenames.`,
    ]);
    expect(run.errors).toEqual([]);
  });

  it("fails on a retired filename and names the replacement", async () => {
    await run.write(
      "src/features/demo/api.ts",
      "export const apiHandlers = {};\n",
    );
    expect(await runFeatureLayoutCheck(`${run.path}/src`, run.output)).toBe(1);
    expect(run.errors[0]).toBe(
      `${run.path}/src/features/demo/api.ts [retired-name]: uses retired entry name "api.ts" — rename to api-routes.ts`,
    );
    assertStringIncludes(
      run.errors.at(-1) ?? "",
      "1 feature layout issue(s) found",
    );
    expect(run.logs).toEqual([]);
  });

  it("skips non-TypeScript files", async () => {
    await run.write("src/features/demo/api.md", "docs\n");
    expect(await runFeatureLayoutCheck(`${run.path}/src`, run.output)).toBe(0);
  });
});

describe("the checked tree and CLI entry", () => {
  it("scans src", () => {
    expect(SOURCE_DIR).toBe("src");
  });

  it("matches the deno.json task permissions in its shebang", () => {
    const firstLine = Deno.readTextFileSync(
      "scripts/check-feature-layout.ts",
    ).split("\n")[0];
    const task = JSON.parse(Deno.readTextFileSync("deno.json")).tasks[
      "check:feature-layout"
    ];
    expect(firstLine).toBe(
      `#!/usr/bin/env -S ${task.replace(/ scripts\/check-feature-layout\.ts$/, "")}`,
    );
  });
});
