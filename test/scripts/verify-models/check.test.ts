import { expect } from "@std/expect";
import { join } from "@std/path";
import { describe, it } from "@std/testing/bdd";
import { requireCounterexample } from "#scripts/verify-models/check.ts";
import { checkArgs, type ModelCheck } from "#scripts/verify-models/jobs.ts";
import { runChecks } from "#scripts/verify-models/run.ts";
import { hasValidWitnesses, modelFrom } from "#scripts/verify-models/spec.ts";
import { tempDir } from "#test-utils/files.ts";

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
const trace = (states: readonly object[], vars = ["cash", "paid"]) =>
  JSON.stringify({
    "#meta": { format: "ITF" },
    states: states.map((state, index) => ({
      "#meta": { index },
      ...state,
    })),
    vars,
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

  it("refuses unknown phases and incomplete or overlong alternatives", () => {
    const check = control("/proof");
    const [start, end] = check.witnesses[0];
    for (const invalid of [
      { phase: "reachable" },
      { phase: "constructor" },
      { phase: "initial", witnesses: [[start, end]] },
      { witnesses: [] },
      { witnesses: [[]] },
      { witnesses: [[start]] },
      {
        witnesses: [
          [start, end],
          [start, end, end],
        ],
      },
      { witnesses: [[start, {}]] },
      { witnesses: [[start, null]] },
      { witnesses: [[start, true]] },
      { witnesses: [[start, Object.create(end)]] },
      { witnesses: [[start, [true]]] },
    ]) {
      expect(hasValidWitnesses({ ...check, ...invalid })).toBe(false);
    }
  });

  it("refuses an invalid field even beside a valid witness field", () => {
    const check = control("/proof");
    for (const typo of [
      undefined,
      null,
      1.5,
      Number.NaN,
      Number.MAX_SAFE_INTEGER + 1,
      { "#bigint": "0" },
      "\b",
    ]) {
      expect(
        hasValidWitnesses({
          ...check,
          witnesses: [[{ cash: 1 }, { cash: 0, typo }]],
        }),
      ).toBe(false);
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

  it("matches a later initial witness with a negative balance and a string state", async () => {
    using dir = tempDir();
    const check = {
      ...control(dir.path),
      phase: "initial",
      witnesses: [[{ cash: 0 }], [{ cash: -1, paid: "pending" }]],
    } as const;
    const start = {
      ...report,
      output: report.output.replace("State 1", "State 0"),
    };
    const file = join(dir.path, "artifacts", "violation1.itf.json");
    await Deno.mkdir(join(dir.path, "artifacts"));
    const balance = { "#bigint": "-1" };
    await Deno.writeTextFile(file, trace([{ cash: balance, paid: "paid" }]));
    await expect(requireCounterexample(start, check)).rejects.toThrow(
      `The trace does not show lost money. Read ${file}.`,
    );
    await Deno.writeTextFile(file, trace([{ cash: balance, paid: "pending" }]));
    const recorded: string[] = [];
    await runChecks(
      [check],
      async () => start,
      1,
      async (entry) => async () => {
        // single-assignment-ignore: Collect the passes for this run.
        recorded.push(entry.phase);
      },
    );
    expect(recorded).toEqual(["initial"]);
  });

  it("records only the requested witness in this check's ITF trace", async () => {
    using dir = tempDir();
    const check = control(dir.path);
    expect(checkArgs(check)).toContain("--run-dir=artifacts");
    await Deno.mkdir(join(dir.path, "artifacts"));
    const file = join(dir.path, "artifacts", "violation1.itf.json");
    const passes: string[] = [];
    const run = () =>
      runChecks(
        [check],
        async () => report,
        1,
        async (entry) => async () => {
          // single-assignment-ignore: Record each cache write in order.
          passes.push(entry.module);
        },
      );
    const unreadable = `Cannot read the ITF trace for lost money. Read ${file}.`;
    await expect(run()).rejects.toThrow(unreadable);
    for (const content of [
      "",
      "{}",
      trace([{ cash: before.cash }, after]),
      trace([before, { cash: { "#bigint": "0" } }]),
      trace([before, { ...after, cash: { "#bigint": "-9007199254740992" } }]),
      trace([before, { ...after, cash: { "#bigint": "1.2" } }]),
      trace([before, { ...after, cash: { "#bigint": "0", other: true } }]),
      trace([before, { ...after, cash: 0 }]),
      trace([before, { ...after, extra: {} }]),
      trace([before, after], ["cash", "paid", "toString"]),
      trace([before, after], ["cash", "paid", "#meta"]),
      trace([before, after]).replace('"index":1', '"index":1.5'),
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
      trace([before, after], ["cash"]),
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
  });
});
