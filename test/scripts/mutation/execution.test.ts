import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stateCell } from "#scripts/fp.ts";
import { TEST_FILE_BATCH_SIZE } from "#scripts/mutation/batch.ts";
import {
  type BatchFailure,
  type BatchRunResult,
  createStaticGates,
  mutantTestEnv,
  runTests,
  type StaticGateDeps,
  testEnv,
  toStatus,
} from "#scripts/mutation/execution.ts";
import { projectRoot } from "#scripts/project-root.ts";
import { stripeMockPortFromEnv } from "#scripts/stripe-mock.ts";
import {
  captureCommands,
  stubDenoCommand,
} from "#test-utils/command-capture.ts";
import { TEST_STATE_DIR_ENV } from "#test-utils/test-state-env.ts";

const config = {
  batchJobs: 1,
  env: {},
  limitMs: 60_000,
  testFiles: ["test/shared/example.test.ts"],
};

const passingBatch = (): BatchRunResult => ({ code: 0, output: "" });

const testFilesAcrossBatches = Array.from(
  { length: TEST_FILE_BATCH_SIZE * 2 + 1 },
  (_, index) => `test/${index}.ts`,
);

const mixedMutationFiles = [
  "test/shared/example.test.ts",
  "specs/payments/example.feature",
];

const runCapturedMutation = async (
  output?: Deno.CommandOutput,
): Promise<{
  captured: ReturnType<typeof captureCommands>;
  result: Awaited<ReturnType<typeof runTests>>;
}> => {
  const captured = captureCommands(output);
  using _command = stubDenoCommand(captured.Command);
  const result = await runTests(
    { ...config, testFiles: mixedMutationFiles },
    new AbortController().signal,
  );
  return { captured, result };
};

const onAbortResolve =
  (result: BatchRunResult) =>
  (signal: AbortSignal): Promise<BatchRunResult> =>
    new Promise((resolve) =>
      signal.addEventListener("abort", () => resolve(result), { once: true }),
    );

const runConcurrentFailure = async (
  firstBatch: (signal: AbortSignal) => Promise<BatchRunResult>,
  secondOutput = "",
): Promise<{
  batches: string[][];
  calls: number;
  failure: BatchFailure | undefined;
  outcome: string;
}> => {
  const batches = stateCell<string[][]>([]);
  const result = await runTests(
    { ...config, batchJobs: 2, testFiles: testFilesAcrossBatches },
    new AbortController().signal,
    {
      runBatch: (batch, signal) => {
        const next = batches.update((seen) => [...seen, batch]);
        return next.length === 2
          ? Promise.resolve({ code: 1, output: secondOutput })
          : firstBatch(signal);
      },
    },
  );
  return {
    batches: batches.get(),
    calls: batches.get().length,
    failure: result.failure,
    outcome: result.outcome,
  };
};

describe("mutation test execution", () => {
  it("builds the mutation child environment from current Stripe settings", () => {
    const env = testEnv(1234);

    expect(env.STRIPE_MOCK_HOST).toBe("localhost");
    expect(env.STRIPE_MOCK_PORT).toBe("1234");
  });

  it("falls back to the stripe-mock this run was told about", () => {
    expect(testEnv().STRIPE_MOCK_PORT).toBe(String(stripeMockPortFromEnv()));
  });

  it("removes stale state only when the mutant needs fresh state", () => {
    const env = { KEEP: "yes", [TEST_STATE_DIR_ENV]: "/stale" };
    expect(mutantTestEnv(env, true)).toEqual({ KEEP: "yes" });
    expect(mutantTestEnv(env, false)).toEqual(env);
  });

  it("runs native Biome and Deno check for static gates", async () => {
    const biomeCalls: Deno.CommandOptions[] = [];
    const denoCalls: Array<{ args: string[]; options: Deno.CommandOptions }> =
      [];
    const deps: StaticGateDeps = {
      commandExit: (command, options) => {
        expect(command).toBe("biome");
        biomeCalls.push(options);
        return Promise.resolve(biomeCalls.length === 1 ? 0 : 1);
      },
      denoExit: (args, options) => {
        denoCalls.push({ args, options });
        return Promise.resolve(2);
      },
    };
    const signal = new AbortController().signal;
    const gates = createStaticGates(deps);
    expect(
      await Promise.all(
        gates.map((gate) => gate.exit("source.ts", projectRoot, signal)),
      ),
    ).toEqual([0, 2]);
    expect(await gates[0]!.exit("second.ts", projectRoot, signal)).toBe(1);
    expect(biomeCalls).toEqual([
      {
        args: [
          "lint",
          "--error-on-warnings",
          "--no-errors-on-unmatched",
          "source.ts",
        ],
        cwd: projectRoot,
        signal,
        stderr: "null",
        stdout: "null",
      },
      {
        args: [
          "lint",
          "--error-on-warnings",
          "--no-errors-on-unmatched",
          "second.ts",
        ],
        cwd: projectRoot,
        signal,
        stderr: "null",
        stdout: "null",
      },
    ]);
    expect(denoCalls).toEqual([
      {
        args: ["check", "source.ts"],
        options: {
          cwd: projectRoot,
          signal,
          stderr: "null",
          stdout: "null",
        },
      },
    ]);
    expect(gates.map(({ label, phase }) => ({ label, phase }))).toEqual([
      { label: "lint", phase: "lint" },
      { label: "type-check", phase: "type-check" },
    ]);
  });

  it("runs the default Deno test command with the mutation flags", async () => {
    const captured = captureCommands();
    using _command = stubDenoCommand(captured.Command);
    expect((await runTests(config, new AbortController().signal)).outcome).toBe(
      "passed",
    );
    expect(captured.commands[0]?.command).toBe(Deno.execPath());
    expect(captured.commands[0]?.options.args).toEqual([
      "test",
      "--no-check",
      "--fail-fast",
      "--allow-all",
      "--parallel",
      "--preload",
      "./test/test-utils/preload.ts",
      "--v8-flags=--expose-gc",
      "test/shared/example.test.ts",
    ]);
  });

  it("runs Cucumber Features after direct mutation tests", async () => {
    const { captured, result } = await runCapturedMutation();
    expect(result.outcome).toBe("passed");
    expect(captured.commands.map(({ options }) => options.args)).toEqual([
      [
        "test",
        "--no-check",
        "--fail-fast",
        "--allow-all",
        "--parallel",
        "--preload",
        "./test/test-utils/preload.ts",
        "--v8-flags=--expose-gc",
        "test/shared/example.test.ts",
      ],
      [
        "run",
        "--v8-flags=--expose-gc",
        "-A",
        "./scripts/run-specs.ts",
        "--no-harness",
        "--no-reports",
        "--fail-fast",
        "specs/payments/example.feature",
      ],
    ]);
  });

  it("runs all Features once after concurrent direct batches", async () => {
    const features = ["specs/a.feature", "specs/b.feature"];
    const batches: string[][] = [];
    const result = await runTests(
      {
        ...config,
        batchJobs: 2,
        testFiles: [...testFilesAcrossBatches, ...features],
      },
      new AbortController().signal,
      {
        runBatch: (batch) => {
          batches.push(batch);
          return Promise.resolve(passingBatch());
        },
      },
    );

    expect(result.outcome).toBe("passed");
    expect(batches.slice(0, -1).flat()).toEqual(testFilesAcrossBatches);
    expect(batches.at(-1)).toEqual(features);
  });

  it("does not run Cucumber after a direct mutation test fails", async () => {
    const { captured, result } = await runCapturedMutation({
      code: 1,
      signal: null,
      stderr: new Uint8Array(),
      stdout: new Uint8Array(),
      success: false,
    });
    expect(result.outcome).toBe("failed");
    expect(captured.commands).toHaveLength(1);
  });

  it("keeps the failing batch with its captured output", async () => {
    const { result } = await runCapturedMutation({
      code: 1,
      signal: null,
      stderr: new TextEncoder().encode("error: import failed"),
      stdout: new TextEncoder().encode("not ok 1 a test\n"),
      success: false,
    });
    expect(result.outcome).toBe("failed");
    expect(result.failure).toEqual({
      batch: ["test/shared/example.test.ts"],
      output: "not ok 1 a test\nerror: import failed",
    });
  });

  it("surfaces subprocess infrastructure failures", async () => {
    await expect(
      runTests(config, new AbortController().signal, {
        runBatch: () => Promise.reject(new Error("spawn failed")),
      }),
    ).rejects.toThrow("spawn failed");
  });

  it("classifies an aborted subprocess as timed out", async () => {
    const controller = new AbortController();
    controller.abort();
    expect(
      await runTests(config, controller.signal, {
        runBatch: () =>
          Promise.reject(new DOMException("Stopped", "AbortError")),
      }),
    ).toEqual({ durationMs: expect.any(Number), outcome: "cancelled" });
  });

  it("classifies a subprocess error after its deadline aborts", async () => {
    const controller = new AbortController();
    const result = await runTests(config, controller.signal, {
      runBatch: () => {
        controller.abort();
        return Promise.reject(new DOMException("Stopped", "AbortError"));
      },
    });
    expect(result.outcome).toBe("cancelled");
  });

  it("classifies a terminated child as cancelled, not failed, after its deadline aborts", async () => {
    const controller = new AbortController();
    const result = await runTests(config, controller.signal, {
      runBatch: () => {
        controller.abort();
        return Promise.resolve({ code: 1, output: "killed by SIGTERM" });
      },
    });
    expect(result).toEqual({
      durationMs: expect.any(Number),
      outcome: "cancelled",
    });
  });

  it("stops before another batch when the deadline expires", async () => {
    const controller = new AbortController();
    let calls = 0;
    const result = await runTests(
      { ...config, testFiles: testFilesAcrossBatches },
      controller.signal,
      {
        runBatch: () => {
          calls += 1;
          controller.abort();
          return Promise.resolve(passingBatch());
        },
      },
    );
    expect(result.outcome).toBe("cancelled");
    expect(calls).toBe(1);
  });

  it("stops before another batch after a non-zero test exit", async () => {
    let calls = 0;
    const result = await runTests(
      { ...config, testFiles: testFilesAcrossBatches },
      new AbortController().signal,
      {
        runBatch: () => {
          calls += 1;
          return Promise.resolve({ code: 1, output: "boom" });
        },
      },
    );
    expect(result.outcome).toBe("failed");
    expect(result.failure?.output).toBe("boom");
    expect(calls).toBe(1);
  });

  it("stops concurrent batches after the first test failure", async () => {
    const { calls, outcome } = await runConcurrentFailure(
      (signal) =>
        new Promise((_, reject) =>
          signal.addEventListener(
            "abort",
            () => reject(new DOMException("Stopped", "AbortError")),
            { once: true },
          ),
        ),
    );
    expect({ calls, outcome }).toEqual({ calls: 2, outcome: "failed" });
  });

  it("accepts a concurrent batch that finishes while another fails", async () => {
    const { calls, outcome } = await runConcurrentFailure(
      onAbortResolve(passingBatch()),
    );
    expect({ calls, outcome }).toEqual({ calls: 2, outcome: "failed" });
  });

  it("keeps the first failing batch when an aborted sibling exits non-zero", async () => {
    const result = await runConcurrentFailure(
      onAbortResolve({ code: 137, output: "" }),
      "AssertionError",
    );
    expect(result.calls).toBe(2);
    expect(result.outcome).toBe("failed");
    expect(result.failure).toEqual({
      batch: result.batches[1],
      output: "AssertionError",
    });
  });

  it("maps every process outcome to its mutation status", () => {
    expect([
      toStatus("passed"),
      toStatus("failed"),
      toStatus("cancelled"),
    ]).toEqual(["survived", "killed", "cancelled"]);
  });
});

describe("the batch clock", () => {
  it("stops a batch that outlives the limit and keeps the cause", async () => {
    const result = await runTests(
      { ...config, limitMs: 0 },
      new AbortController().signal,
      {
        runBatch: (_batch, signal) =>
          new Promise((_, reject) => {
            signal.addEventListener(
              "abort",
              () => reject(new DOMException("Stopped", "AbortError")),
              { once: true },
            );
          }),
      },
    );

    expectFrozenLimitResult(result);
  });

  const expectFrozenLimitResult = (
    result: Awaited<ReturnType<typeof runTests>>,
  ) => {
    expect(result).toEqual({
      durationMs: expect.any(Number),
      frozen: {
        batch: ["test/shared/example.test.ts"],
        durationMs: expect.any(Number),
        limitMs: 0,
      },
      outcome: "cancelled",
    });
  };

  it("does not record a kill from a batch the limit stopped", async () => {
    // The limit kills the child, and a killed child exits non-zero. That code
    // says nothing about the tests, so it must not read as a kill.
    const result = await runTests(
      { ...config, limitMs: 0 },
      new AbortController().signal,
      {
        runBatch: (_batch, signal) =>
          new Promise((resolve) => {
            signal.addEventListener(
              "abort",
              () => resolve({ code: 1, output: "killed by SIGTERM" }),
              { once: true },
            );
          }),
      },
    );

    expectFrozenLimitResult(result);
  });

  it("leaves a batch unbounded when the run has no baseline", async () => {
    const result = await runTests(
      { ...config, limitMs: null },
      new AbortController().signal,
      { runBatch: () => Promise.resolve(passingBatch()) },
    );

    expect(result).toEqual({
      durationMs: expect.any(Number),
      outcome: "passed",
    });
  });
});
