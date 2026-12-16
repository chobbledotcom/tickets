import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stateCell } from "#scripts/fp.ts";
import { TEST_FILE_BATCH_SIZE } from "#scripts/mutation/batch.ts";
import { type BatchRunResult, runTests } from "#scripts/mutation/execution.ts";

const testFilesAcrossBatches = Array.from(
  { length: TEST_FILE_BATCH_SIZE * 2 + 1 },
  (_, index) => `test/${index}.ts`,
);

describe("mutation test execution worker errors", () => {
  it("aborts sibling workers and waits for them to settle before rejecting", async () => {
    const calls = stateCell(0);
    const worker2Started = Promise.withResolvers<AbortSignal>();
    const worker2Release = Promise.withResolvers<BatchRunResult>();
    const worker2Settled = stateCell(false);
    const runSettled = stateCell(false);

    const running = runTests(
      {
        batchJobs: 2,
        env: {},
        limitMs: 60_000,
        testFiles: testFilesAcrossBatches,
      },
      new AbortController().signal,
      {
        runBatch: async (_batch, signal) => {
          const index = calls.update((count) => count + 1);
          if (index === 1) {
            await worker2Started.promise;
            throw new Error("spawn failed");
          }
          worker2Started.resolve(signal);
          const result = await worker2Release.promise;
          worker2Settled.write(true);
          return result;
        },
      },
    );
    const outcome = (async (): Promise<unknown> => {
      try {
        await running;
        return null;
      } catch (error) {
        return error;
      } finally {
        runSettled.write(true);
      }
    })();

    try {
      const worker2Signal = await worker2Started.promise;
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(worker2Signal.aborted).toBe(true);
      expect(runSettled.get()).toBe(false);

      worker2Release.resolve({ code: 143, output: "" });
      const error = await outcome;
      expect(worker2Settled.get()).toBe(true);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe("spawn failed");
    } finally {
      worker2Release.resolve({ code: 143, output: "" });
      await outcome;
    }
  });
});
