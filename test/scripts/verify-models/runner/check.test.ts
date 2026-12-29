import { unreachable } from "@std/assert";
import { expect } from "@std/expect";
import { join } from "@std/path";
import { describe, it } from "@std/testing/bdd";
import { modelFrom } from "#scripts/verify-models/registry.ts";
import { checkArgs } from "#scripts/verify-models/runner/jobs.ts";
import {
  requireVerdict,
  runChecks,
} from "#scripts/verify-models/runner/run.ts";
import { hasValidWitnesses } from "#scripts/verify-models/spec.ts";
import { tempDir } from "#test-utils/files.ts";
import {
  control,
  initialReport,
  one,
  report,
  saveTrace,
  trace,
  zero,
} from "./trace-fixture.ts";

const before = { cash: one, paid: false };
const after = { cash: zero, paid: true };

describe("negative control evidence", () => {
  it("rejects an accepted corruption", async () => {
    await expect(
      requireVerdict({ code: 0, output: "NoError" }, control("/proof")),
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
      await expect(requireVerdict(result, control("/proof"))).rejects.toThrow(
        /no invariant violation and trace/,
      );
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
          compiler: "finite",
          context: [],
          controls: [[invalid.name, invalid.phase, "fault", invalid.witnesses]],
          data: "clean",
          module: invalid.module,
          trace: {},
        },
        unreachable.bind(
          null,
          "Invalid controls must fail before the model loads.",
        ),
      ),
    ).toThrow("Invalid step witness for lost money.");
    await expect(requireVerdict(report, invalid)).rejects.toThrow(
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
    const balance = { "#bigint": "-1" };
    const file = await saveTrace(dir.path, { cash: balance, paid: "paid" });
    await expect(requireVerdict(initialReport, check)).rejects.toThrow(
      new RegExp(
        `The trace does not show lost money\\. Read .*\\n[\\s\\S]*${initialReport.output.replaceAll(".", "\\.")}`,
      ),
    );
    await Deno.writeTextFile(file, trace([{ cash: balance, paid: "pending" }]));
    const recorded: string[] = [];
    await runChecks(
      [check],
      async () => initialReport,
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
    const unreadable = `Cannot read the ITF trace for lost money. Read ${file}.\n${report.output}`;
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
      trace([before, after], []),
      trace([before, after]).replace('"index":1', '"index":2'),
    ]) {
      await Deno.writeTextFile(file, content);
      await expect(run()).rejects.toThrow(
        new RegExp(
          `The trace does not show lost money\\. Read .*\\n[\\s\\S]*${report.output.replaceAll(".", "\\.")}`,
        ),
      );
    }
    expect(passes).toEqual([]);
    await Deno.writeTextFile(file, trace([before, after]));
    await run();
    expect(passes).toEqual(["Payments"]);
  });
});
