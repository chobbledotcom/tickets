import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stateCell } from "#scripts/fp.ts";
import { type BatchRunResult, runTests } from "#scripts/mutation/execution.ts";

const baseConfig = {
  batchJobs: 1,
  env: {},
  limitMs: 60_000,
};

const featureBatch = ["specs/payments/example.feature"];

const passingBatch = (): BatchRunResult => ({ code: 0, output: "" });

describe("mutation Cucumber Feature execution", () => {
  it("reports Feature-only failure with batch and output, and skips when pre-aborted", async () => {
    const failed = await runTests(
      { ...baseConfig, testFiles: featureBatch },
      new AbortController().signal,
      {
        runBatch: () => Promise.resolve({ code: 1, output: "scenario failed" }),
      },
    );
    expect(failed.outcome).toBe("failed");
    expect(failed.failure).toEqual({
      batch: featureBatch,
      output: "scenario failed",
    });

    const controller = new AbortController();
    controller.abort();
    const calls = stateCell(0);
    const aborted = await runTests(
      { ...baseConfig, testFiles: featureBatch },
      controller.signal,
      {
        runBatch: () => {
          calls.update((count) => count + 1);
          return Promise.resolve(passingBatch());
        },
      },
    );
    expect(aborted.outcome).toBe("cancelled");
    expect(calls.get()).toBe(0);
  });

  it("does not start Cucumber when the signal aborts right after direct tests pass", async () => {
    const controller = new AbortController();
    const batches = stateCell<string[][]>([]);
    const result = await runTests(
      {
        ...baseConfig,
        testFiles: ["test/shared/example.test.ts", ...featureBatch],
      },
      controller.signal,
      {
        runBatch: (batch) => {
          batches.update((seen) => [...seen, batch]);
          controller.abort();
          return Promise.resolve(passingBatch());
        },
      },
    );
    expect(result.outcome).toBe("cancelled");
    expect(batches.get()).toEqual([["test/shared/example.test.ts"]]);
  });

  it("records frozen cause when a Feature batch outlives its limit", async () => {
    const result = await runTests(
      { ...baseConfig, limitMs: 0, testFiles: featureBatch },
      new AbortController().signal,
      {
        runBatch: (_batch, signal) =>
          new Promise((_, reject) => {
            signal.addEventListener(
              "abort",
              () => reject(new DOMException("Feature timed out", "AbortError")),
              { once: true },
            );
          }),
      },
    );
    expect(result).toEqual({
      durationMs: expect.any(Number),
      frozen: {
        batch: featureBatch,
        durationMs: expect.any(Number),
        limitMs: 0,
      },
      outcome: "cancelled",
    });
  });
});
