import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { stateCell } from "#scripts/fp.ts";
import {
  type BaselineDeps,
  type EstablishBaselineConfig,
  establishBaseline,
  measureSpecBaseline,
  reportBaselineFailures,
} from "#scripts/mutation/baseline.ts";
import type {
  TestRunConfig,
  TestRunResult,
} from "#scripts/mutation/execution.ts";
import { timeLimit } from "#scripts/mutation/plan.ts";

type Call = Readonly<{ config: TestRunConfig; signal: AbortSignal }>;

const BASELINE_LIMIT_MS = 600_000;
const BASELINE_ENV = { STRIPE_MOCK_PORT: "12111" };

const deps = (
  runTest: (
    config: TestRunConfig,
    signal: AbortSignal,
  ) => Promise<TestRunResult>,
): BaselineDeps => ({ runTest });

const passing = (): TestRunResult => ({ durationMs: 1, outcome: "passed" });

const failed = (output = "boom"): TestRunResult => ({
  durationMs: 1,
  failure: { batch: ["test/a.test.ts"], output },
  outcome: "failed",
});

const frozen = (limitMs = 5): TestRunResult => ({
  durationMs: 1,
  frozen: { batch: ["test/a.test.ts"], durationMs: 9, limitMs },
  outcome: "cancelled",
});

const cancelled = (): TestRunResult => ({
  durationMs: 1,
  outcome: "cancelled",
});

const baselineConfig = (
  changes: Partial<EstablishBaselineConfig> = {},
): EstablishBaselineConfig => ({
  batchJobs: 2,
  directTestSets: [["test/a.test.ts", "test/b.test.ts"]],
  env: BASELINE_ENV,
  integrationTestFiles: [],
  signal: new AbortController().signal,
  specTestFiles: [],
  unfinishedExit: () => null,
  ...changes,
});

const captureConsole = async <T>(
  run: () => Promise<T>,
): Promise<{ errors: string[]; logs: string[]; result: T }> => {
  const logs = stateCell<string[]>([]);
  const errors = stateCell<string[]>([]);
  using _log = stub(console, "log", (line: unknown) => {
    logs.update((entries) => [...entries, String(line)]);
  });
  using _error = stub(console, "error", (line: unknown) => {
    errors.update((entries) => [...entries, String(line)]);
  });
  const result = await run();
  return { errors: errors.get(), logs: logs.get(), result };
};

describe("establishing the mutation baseline", () => {
  it("times each Deno file on its own, verifies shared fast groups once, and skips Features upfront", async () => {
    const calls = stateCell<Call[]>([]);
    const signal = new AbortController().signal;
    const { logs, result } = await captureConsole(() =>
      establishBaseline(
        baselineConfig({
          directTestSets: [
            ["test/a.test.ts", "test/b.test.ts"],
            ["test/a.test.ts", "test/b.test.ts"],
            ["test/c.test.ts"],
          ],
          integrationTestFiles: ["test/blackbox/d.test.ts"],
          signal,
          specTestFiles: ["specs/a.feature"],
        }),
        deps((config, callSignal) => {
          calls.update((entries) => [
            ...entries,
            { config, signal: callSignal },
          ]);
          return Promise.resolve(passing());
        }),
      ),
    );

    expect(result.status).toBe("passed");
    if (result.status !== "passed") throw new Error("Expected a pass");
    expect(result.timings.map(({ file }) => file).toSorted()).toEqual([
      "test/a.test.ts",
      "test/b.test.ts",
      "test/blackbox/d.test.ts",
      "test/c.test.ts",
    ]);
    const singleFileCalls = calls
      .get()
      .filter(({ config }) => config.testFiles.length === 1);
    const groupedCalls = calls
      .get()
      .filter(({ config }) => config.testFiles.length > 1);
    expect(singleFileCalls).toHaveLength(4);
    expect(
      singleFileCalls.every(
        ({ config, signal: callSignal }) =>
          config.batchJobs === 1 &&
          config.limitMs === BASELINE_LIMIT_MS &&
          config.env === BASELINE_ENV &&
          callSignal === signal,
      ),
    ).toBe(true);
    // Identical shared group ["test/a.test.ts", "test/b.test.ts"] runs once.
    expect(groupedCalls).toHaveLength(1);
    expect(groupedCalls[0]?.config.testFiles.toSorted()).toEqual([
      "test/a.test.ts",
      "test/b.test.ts",
    ]);
    expect(groupedCalls[0]?.config.batchJobs).toBe(2);
    expect(calls.get().flatMap(({ config }) => config.testFiles)).not.toContain(
      "specs/a.feature",
    );
    expect(logs.join("\n")).toContain("Baseline passed in");
  });

  it("defers Cucumber Features and skips Deno timing when only Features are selected", async () => {
    const calls = stateCell(0);
    const { logs, result } = await captureConsole(() =>
      establishBaseline(
        baselineConfig({
          directTestSets: [[]],
          specTestFiles: ["specs/a.feature", "specs/b.feature"],
        }),
        deps(() => {
          calls.update((count) => count + 1);
          return Promise.resolve(passing());
        }),
      ),
    );

    expect(result).toEqual({ status: "passed", timings: [] });
    expect(calls.get()).toBe(0);
    expect(logs.join("\n")).toContain(
      "2 Cucumber Feature(s) will be baselined on demand",
    );
  });

  it("runs no grouped verification when every test set holds a single file", async () => {
    const calls = stateCell<string[][]>([]);
    const { result } = await captureConsole(() =>
      establishBaseline(
        baselineConfig({
          directTestSets: [["test/a.test.ts"]],
          integrationTestFiles: ["test/blackbox/b.test.ts"],
        }),
        deps((config) => {
          calls.update((entries) => [...entries, config.testFiles]);
          return Promise.resolve(passing());
        }),
      ),
    );

    expect(result.status).toBe("passed");
    expect(calls.get().toSorted()).toEqual([
      ["test/a.test.ts"],
      ["test/blackbox/b.test.ts"],
    ]);
  });

  it("reports failed, frozen, and cancelled single-file baselines and stops", async () => {
    const cases = [
      [failed("not ok 1"), ["Unmutated test/a.test.ts failed.", "not ok 1"]],
      [
        frozen(BASELINE_LIMIT_MS),
        [`Unmutated test/a.test.ts ran past its ${BASELINE_LIMIT_MS}ms limit.`],
      ],
      [
        cancelled(),
        ["Unmutated test/a.test.ts was cancelled before it passed."],
      ],
    ] as const;
    for (const [outcome, snippets] of cases) {
      const { errors, result } = await captureConsole(() =>
        establishBaseline(
          baselineConfig({ directTestSets: [["test/a.test.ts"]] }),
          deps(() => Promise.resolve(outcome)),
        ),
      );
      expect(result).toEqual({ code: 1, status: "stopped" });
      for (const snippet of snippets) {
        expect(errors.join("\n")).toContain(snippet);
      }
    }
  });

  it("reports a shared fast group that fails together", async () => {
    const callCount = stateCell(0);
    const { errors, result } = await captureConsole(() =>
      establishBaseline(
        baselineConfig(),
        deps(() =>
          Promise.resolve(
            callCount.update((count) => count + 1) <= 2
              ? passing()
              : failed("group fail"),
          ),
        ),
      ),
    );

    expect(result).toEqual({ code: 1, status: "stopped" });
    const joined = errors.join("\n");
    expect(joined).toContain(
      "Unmutated run of the 2 fast files together failed.",
    );
    expect(joined).toContain("group fail");
  });

  it("stops with the unfinished exit code when stopped during per-file or grouped baseline", async () => {
    const afterTiming = await captureConsole(() =>
      establishBaseline(
        baselineConfig({ unfinishedExit: () => 130 }),
        deps(() => Promise.resolve(passing())),
      ),
    );
    expect(afterTiming.result).toEqual({ code: 130, status: "stopped" });
    expect(afterTiming.errors).toEqual([]);

    const checks = stateCell(0);
    const afterGroups = await captureConsole(() =>
      establishBaseline(
        baselineConfig({
          unfinishedExit: () =>
            checks.update((count) => count + 1) === 2 ? 1 : null,
        }),
        deps(() => Promise.resolve(passing())),
      ),
    );
    expect(afterGroups.result).toEqual({ code: 1, status: "stopped" });
    expect(afterGroups.errors).toEqual([]);
  });
});

describe("measuring the Cucumber Feature baseline", () => {
  it("runs all Features in one batch and returns a derived time limit", async () => {
    const calls = stateCell<Call[]>([]);
    const signal = new AbortController().signal;
    const measured = await measureSpecBaseline(
      ["specs/a.feature", "specs/b.feature"],
      { env: BASELINE_ENV, signal },
      deps((config, callSignal) => {
        calls.update((entries) => [...entries, { config, signal: callSignal }]);
        return Promise.resolve(passing());
      }),
    );

    expect(measured.status).toBe("passed");
    if (measured.status !== "passed") throw new Error("Expected a pass");
    expect(calls.get()).toEqual([
      {
        config: {
          batchJobs: 1,
          env: BASELINE_ENV,
          limitMs: BASELINE_LIMIT_MS,
          testFiles: ["specs/a.feature", "specs/b.feature"],
        },
        signal,
      },
    ]);
    expect(measured.limitMs).toBe(
      timeLimit({
        files: ["specs/a.feature", "specs/b.feature"],
        ms: measured.ms,
      }),
    );
  });

  it("names a single failing Feature, a failing Feature group, or a frozen baseline", async () => {
    const signal = new AbortController().signal;
    const single = await measureSpecBaseline(
      ["specs/a.feature"],
      { env: BASELINE_ENV, signal },
      deps(() => Promise.resolve(failed("scenario failed"))),
    );
    expect(single).toEqual({
      failure: {
        message: "Unmutated specs/a.feature failed.",
        output: "scenario failed",
      },
      status: "failed",
    });

    const multiple = await measureSpecBaseline(
      ["specs/a.feature", "specs/b.feature"],
      { env: BASELINE_ENV, signal },
      deps(() => Promise.resolve(failed("two scenarios failed"))),
    );
    expect(multiple).toEqual({
      failure: {
        message: "Unmutated run of 2 Cucumber Feature(s) failed.",
        output: "two scenarios failed",
      },
      status: "failed",
    });

    const timedOut = await measureSpecBaseline(
      ["specs/a.feature"],
      { env: BASELINE_ENV, signal },
      deps(() => Promise.resolve(frozen(BASELINE_LIMIT_MS))),
    );
    expect(timedOut).toEqual({
      failure: {
        message: `Unmutated specs/a.feature ran past its ${BASELINE_LIMIT_MS}ms limit.`,
      },
      status: "failed",
    });
  });

  it("returns cancelled when aborted or cancelled without a freeze", async () => {
    const controller = new AbortController();
    const aborted = await measureSpecBaseline(
      ["specs/a.feature"],
      { env: BASELINE_ENV, signal: controller.signal },
      deps(() => {
        controller.abort();
        return Promise.resolve(passing());
      }),
    );
    expect(aborted).toEqual({ status: "cancelled" });

    const cancelledRun = await measureSpecBaseline(
      ["specs/a.feature"],
      { env: BASELINE_ENV, signal: new AbortController().signal },
      deps(() => Promise.resolve(cancelled())),
    );
    expect(cancelledRun).toEqual({ status: "cancelled" });
  });

  it("prints failure details and omits blank child output", () => {
    const lines = stateCell<string[]>([]);
    using _error = stub(console, "error", (line: unknown) => {
      lines.update((entries) => [...entries, String(line)]);
    });
    reportBaselineFailures([
      { message: "Unmutated specs/a.feature failed.", output: "boom" },
      { message: "Unmutated specs/b.feature failed.", output: "   " },
      { message: "Unmutated specs/c.feature was cancelled before it passed." },
    ]);

    // 3 messages + 1 non-blank output + 3 fixed guidance lines = 7 lines.
    expect(lines.get()).toHaveLength(7);
    expect(lines.get().some((line) => line.trim() === "")).toBe(false);
    expect(lines.get().join("\n")).toContain("boom");
    expect(lines.get().join("\n")).toContain("Baseline tests did not pass.");
  });
});
