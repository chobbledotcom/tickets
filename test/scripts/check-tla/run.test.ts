import { expect } from "@std/expect";
import { resolve } from "@std/path";
import { it } from "@std/testing/bdd";
import { checkVerification } from "#scripts/check-tla/run.ts";
import { collectTlaSources } from "#scripts/tla/files.ts";
import { tempDir } from "#test-utils/files.ts";

for (const [file, problem] of [
  ["Unregistered.tla", /unregistered-module.*Unregistered\.tla/],
  ["Stale.model", /Stale\.model.*unregistered-model/],
  ["ModelRules.model", /ModelRules\.model.*unregistered-model/],
  ["TwoWorkers.model", /TwoWorkers\.model.*missing-model/],
] as const) {
  it(`reports ${file} when the inventory and registry disagree`, async () => {
    const sources = await collectTlaSources(["verification"], true);
    const path = resolve("verification", file);
    const files = sources.includes(path)
      ? sources.filter((name) => name !== path)
      : [...sources, path];
    const errors: string[] = [];
    const logged: string[] = [];
    const result = await checkVerification(
      { log: logged.push.bind(logged), logError: errors.push.bind(errors) },
      {
        collect: () => Promise.resolve(files),
        stat: Deno.stat,
      },
    );
    expect(result).toBe(1);
    expect(logged).toEqual([]);
    expect(errors[0]).toMatch(problem);
  });
}

it("a directory cannot stand in for a declared review source", async () => {
  using dir = tempDir();
  const directory = await Deno.stat(dir.path);
  await expect(
    checkVerification(undefined, {
      collect: collectTlaSources,
      stat: () => Promise.resolve(directory),
    }),
  ).rejects.toThrow(/review context is not a source file/);
});
