import { join } from "node:path";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { requireCounterexample } from "#scripts/verify-models/check.ts";
import { checkArgs, type ModelCheck } from "#scripts/verify-models/jobs.ts";
import { runChecks } from "#scripts/verify-models/run.ts";
import { withTempDir } from "#test-utils/files.ts";

const control = (directory: string) =>
  ({
    directory,
    kind: "control",
    module: "Payments",
    name: "lost money",
    phase: "step",
    witnesses: [[{ cash: 1 }, { cash: 0, paid: true }]],
  }) as const satisfies ModelCheck;
const report = {
  code: 12,
  output:
    "Check the trace in: artifacts/violation1.tla, artifacts/violation1.itf.json\nState 1: state invariant 3 violated.",
};
const before = { cash: { "#bigint": "1" }, paid: false };
const after = { cash: { "#bigint": "0" }, paid: true };
const trace = (states: readonly object[]) =>
  JSON.stringify({
    "#meta": { format: "ITF" },
    states: states.map((state, index) => ({
      "#meta": { index },
      ...state,
    })),
    vars: ["cash", "paid"],
  });

describe("negative control evidence", () => {
  it("rejects an accepted corruption", async () => {
    await expect(
      requireCounterexample({ code: 0, output: "NoError" }, control("/proof")),
    ).rejects.toThrow(/accepted lost money/);
  });

  it("rejects crashes, the wrong phase and incomplete reports", async () => {
    for (const result of [
      { ...report, code: 255 },
      { ...report, output: report.output.replace("State 1", "State 0") },
      { ...report, output: "State 1: state invariant 0 violated." },
      {
        ...report,
        output: "Check the trace in: artifacts/violation1.itf.json",
      },
    ]) {
      await expect(
        requireCounterexample(result, control("/proof")),
      ).rejects.toThrow(/no invariant violation and trace/);
    }
  });

  it("records only the requested witness in this check's ITF trace", () =>
    withTempDir(async (root) => {
      const check = control(root);
      expect(checkArgs(check)).toContain("--run-dir=artifacts");
      await Deno.mkdir(join(root, "artifacts"));
      const file = join(root, "artifacts", "violation1.itf.json");
      const passes: string[] = [];
      const run = () =>
        runChecks([check], async () => report, 1, {
          known: async () => false,
          record: async (entry) => {
            // single-assignment-ignore: Record each cache write in order.
            passes.push(entry.module);
          },
        });
      await expect(run()).rejects.toBeInstanceOf(Deno.errors.NotFound);
      for (const content of [
        "",
        "{}",
        trace([]),
        trace([after]),
        trace([before, before]),
        trace([after, after]),
        trace([before, { cash: { "#bigint": "0" } }]),
        trace([before, after]).replace('"index":1', '"index":2'),
      ]) {
        await Deno.writeTextFile(file, content);
        await expect(run()).rejects.toBeInstanceOf(Error);
      }
      expect(passes).toEqual([]);
      await Deno.writeTextFile(file, trace([before, after]));
      await run();
      expect(passes).toEqual(["Payments"]);
    }));
});
