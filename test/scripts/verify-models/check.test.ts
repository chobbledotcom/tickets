import { unreachable } from "@std/assert";
import { expect } from "@std/expect";
import { join } from "@std/path";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { checkArgs, type ModelCheck } from "#scripts/verify-models/jobs.ts";
import { modelFrom } from "#scripts/verify-models/registry.ts";
import { requireVerdict, runChecks } from "#scripts/verify-models/run.ts";
import { hasValidWitnesses } from "#scripts/verify-models/spec.ts";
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
const initialReport = {
  ...report,
  output: report.output.replace("State 1", "State 0"),
};
const one = { "#bigint": "1" };
const zero = { "#bigint": "0" };
const before = { cash: one, paid: false };
const after = { cash: zero, paid: true };
const trace = (states: readonly object[], vars = ["cash", "paid"]) =>
  JSON.stringify({
    "#meta": { format: "ITF" },
    states: states.map((state, index) => ({
      "#meta": { index },
      ...state,
    })),
    vars,
  });

const saveTrace = async (dir: string, first: object, ...rest: object[]) => {
  const artifacts = join(dir, "artifacts");
  await Deno.mkdir(artifacts);
  const file = join(artifacts, "violation1.itf.json");
  await Deno.writeTextFile(file, trace([first, ...rest], Object.keys(first)));
  return file;
};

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
          context: [],
          controls: [[invalid.name, invalid.phase, "fault", invalid.witnesses]],
          data: "clean",
          module: invalid.module,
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

const proof = (directory: string, module: string, phase: ModelCheck["phase"]) =>
  ({ directory, kind: "proof", module, phase }) as const;

const stepHeading =
  "The step starts in an arbitrary safe state. The trace does not show a path from the initial state.\nBefore -> after one step (Safety fails):";

describe("counterexamples in the checker report", () => {
  it("explains a failed initial check without a fictitious step", async () => {
    using dir = tempDir();
    const check = proof(dir.path, "SubscriptionLifecycle", "initial");
    await saveTrace(dir.path, {
      movesSafe: false,
      paid: zero,
      provider: "past_due",
      recorded: zero,
      stored: "past_due",
    });
    await expect(requireVerdict(initialReport, check)).rejects.toThrow(
      [
        `SubscriptionLifecycle: initial state failed. Read ${dir.path}.`,
        "The initial state violates Safety.",
        "  Subscription checks that the model records: fail",
        "  Paid renewals at Stripe: 0",
        "  Stripe status: past due",
        "  Recorded renewals in the ledger: 0",
        "  Booking status: past due",
        initialReport.output,
      ].join("\n"),
    );
  });

  it("shows the extra place and the unchanged sale without a claim of reachability", async () => {
    using dir = tempDir();
    const check = proof(dir.path, "SealedOrder", "step");
    const sale = {
      age: { "#bigint": "345600000" },
      bookings: one,
      bundle: "order",
      ledger: "booked",
      provider: "stripe",
      refunds: zero,
      row: "none",
      safe: true,
    };
    await saveTrace(dir.path, sale, {
      ...sale,
      bookings: { "#bigint": "2" },
      bundle: "receipt",
      row: "finalized",
      safe: false,
    });
    await expect(requireVerdict(report, check)).rejects.toThrow(
      [
        stepHeading,
        "  Age on the cleanup clock (milliseconds): 345600000 (unchanged)",
        "  Places ever granted: 1 -> 2",
        "  Bundle: the order -> a receipt",
        "  Ledger: a live ticket (unchanged)",
        "  Cleanup clock: Stripe (unchanged)",
        "  Refund requests: 0 (unchanged)",
        "  Payment row: no row -> a final row",
        "  Order checks that the model records: pass -> fail",
        report.output,
      ].join("\n"),
    );
  });

  it("reports the actual runs even if the expected fault differs", async () => {
    using dir = tempDir();
    const check = {
      ...control(dir.path),
      module: "TwoWorkers",
      name: "a run taking a live claim",
      witnesses: [[{ owner: "w1" }, { owner: "w2" }]],
    } as const;
    const file = await saveTrace(
      dir.path,
      {
        expired: false,
        owner: "w1",
        staleRelease: false,
        w1: "active",
        w2: "replaced",
      },
      {
        expired: false,
        owner: "none",
        staleRelease: true,
        w1: "active",
        w2: "done",
      },
    );
    await expect(requireVerdict(report, check)).rejects.toThrow(
      [
        `The trace does not show ${check.name}. Read ${file}.`,
        stepHeading,
        "  Lease: current (unchanged)",
        "  Owner: the first run -> nobody",
        "  Stale release mark: off -> on",
        "  First run: active (unchanged)",
        "  Second run: replaced -> done",
        report.output,
      ].join("\n"),
    );
  });

  it("logs the stored flags and claims together on an expected violation", async () => {
    using dir = tempDir();
    const check = {
      ...control(dir.path),
      module: "NotificationFlagLease",
      name: "a claim without capture",
      witnesses: [[{ email: 2 }, { email: 0, emailLease: "none" }]],
    } as const;
    await saveTrace(
      dir.path,
      {
        email: { "#bigint": "2" },
        emailLease: "none",
        webhooks: one,
        webhooksLease: "none",
      },
      {
        email: zero,
        emailLease: "none",
        webhooks: zero,
        webhooksLease: "w2",
      },
    );
    using log = stub(console, "log", () => {});
    await requireVerdict(report, check);
    const message = [
      "Expected counterexample for NotificationFlagLease: a claim without capture.",
      stepHeading,
      "  Stored email flag: admin (2, orange) -> clear (0)",
      "  Email lease: unclaimed (unchanged)",
      "  Stored webhook flag: online (1, red) -> clear (0)",
      "  Webhook lease: unclaimed -> with the second recovery",
    ].join("\n");
    expect(log.calls.map(({ args }) => args)).toEqual([[message]]);
  });

  it("quotes unfamiliar values and fields without a guessed meaning", async () => {
    using dir = tempDir();
    await saveTrace(dir.path, {
      email: "2",
      emailLease: "sent",
      extra: "bad\nvalue",
    });
    const run = (module: string) =>
      requireVerdict(initialReport, proof(dir.path, module, "initial"));
    await expect(run("NotificationFlagLease")).rejects.toThrow(
      '  Stored email flag: "2"\n  Email lease: sent\n  "extra": "bad\\nvalue"',
    );
    await expect(run("WordSample")).rejects.toThrow(
      '  "email": "2", "emailLease": "sent", "extra": "bad\\nvalue"',
    );
  });

  it("keeps the proof error and checker report if the trace is absent or incomplete", async () => {
    using dir = tempDir();
    const check = proof(dir.path, "TwoWorkers", "step");
    const label = "TwoWorkers: unrestricted safety step";
    const file = join(dir.path, "artifacts", "violation1.itf.json");
    await expect(requireVerdict(report, check)).rejects.toThrow(
      `${label} failed. Read ${dir.path}.\nCannot read the ITF trace for ${label}. Read ${file}.\n${report.output}`,
    );
    await saveTrace(dir.path, { owner: "w2" });
    await expect(requireVerdict(report, check)).rejects.toThrow(
      `${label} failed. Read ${dir.path}.\nThe trace does not match the step check.\n${report.output}`,
    );
  });
});
