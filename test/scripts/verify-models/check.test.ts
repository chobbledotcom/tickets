import { join } from "node:path";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { requireCounterexample } from "#scripts/verify-models/check.ts";
import { checkArgs, type ModelCheck } from "#scripts/verify-models/jobs.ts";
import { runChecks } from "#scripts/verify-models/run.ts";
import { modelFrom } from "#scripts/verify-models/spec.ts";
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

  it("refuses an empty witness pattern at declaration and before a verdict", async () => {
    const invalid = {
      ...control("/proof"),
      witnesses: [
        [{ cash: 1 }, { cash: 0 }],
        [{}, { cash: 0 }],
      ],
    } as const;
    expect(() =>
      modelFrom(
        async () => ({
          clean: async () => "clean",
          fault: async () => "fault",
        }),
        {
          context: [],
          controls: [[invalid.name, invalid.phase, "fault", invalid.witnesses]],
          data: "clean",
          module: invalid.module,
        },
      ),
    ).toThrow("Invalid step witness for lost money.");
    await expect(requireCounterexample(report, invalid)).rejects.toThrow(
      "Invalid step witness for lost money.",
    );
  });

  it("matches a later initial witness with a negative balance and a string state", () =>
    withTempDir(async (root) => {
      const check = {
        ...control(root),
        phase: "initial",
        witnesses: [[{ cash: 0 }], [{ cash: -1, paid: "pending" }]],
      } as const;
      const start = {
        ...report,
        output: report.output.replace("State 1", "State 0"),
      };
      const file = join(root, "artifacts", "violation1.itf.json");
      await Deno.mkdir(join(root, "artifacts"));
      const balance = { "#bigint": "-1" };
      await Deno.writeTextFile(file, trace([{ cash: balance, paid: "paid" }]));
      await expect(requireCounterexample(start, check)).rejects.toThrow(
        `The trace does not show lost money. Read ${file}.`,
      );
      await Deno.writeTextFile(
        file,
        trace([{ cash: balance, paid: "pending" }]),
      );
      const recorded: string[] = [];
      await runChecks([check], async () => start, 1, {
        known: async () => false,
        record: async (entry) => {
          // single-assignment-ignore: Collect the passes for this run.
          recorded.push(entry.phase);
        },
      });
      expect(recorded).toEqual(["initial"]);
    }));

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
      const unreadable = `Cannot read the ITF trace for lost money. Read ${file}.`;
      await expect(run()).rejects.toThrow(unreadable);
      for (const content of [
        "",
        "{}",
        trace([before, { cash: { "#bigint": "0" } }]),
        trace([before, { ...after, cash: { "#bigint": "-9007199254740992" } }]),
        trace([before, { ...after, cash: { "#bigint": "1.2" } }]),
      ]) {
        await Deno.writeTextFile(file, content);
        await expect(run()).rejects.toThrow(unreadable);
      }
      for (const content of [
        trace([]),
        trace([after]),
        trace([before, before]),
        trace([after, after]),
        trace([before, after, after]),
        trace([before, after]).replace('"index":1', '"index":2'),
      ]) {
        await Deno.writeTextFile(file, content);
        await expect(run()).rejects.toThrow(
          `The trace does not show lost money. Read ${file}.`,
        );
      }
      expect(passes).toEqual([]);
      await Deno.writeTextFile(file, trace([before, after]));
      await run();
      expect(passes).toEqual(["Payments"]);
    }));
});
