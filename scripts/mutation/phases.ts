import { type IterateStep, iterateUntilAsync } from "#fp";
import type { EvaluationStatus, FrozenTestRun } from "./summary.ts";

export type MutationPhase =
  | "lint"
  | "type-check"
  | "asset-build"
  | "direct-tests"
  | "test-state"
  | "integration-tests";

export interface PhaseTiming {
  durationMs: number;
  phase: MutationPhase;
}

export interface Measured<T> {
  timing: PhaseTiming;
  value: T;
}

export const measurePhase = async <T>(
  phase: MutationPhase,
  run: () => Promise<T>,
  now: () => number = performance.now.bind(performance),
): Promise<Measured<T>> => {
  const startedAt = now();
  const value = await run();
  return { timing: { durationMs: now() - startedAt, phase }, value };
};

export type TestDetectionPhase =
  | "direct-tests"
  | "test-state"
  | "integration-tests";

export interface TestStageResult {
  detectedBy: TestDetectionPhase | null;
  /** Set when the per-batch limit stopped a batch during this stage. */
  frozen?: FrozenTestRun;
  status: EvaluationStatus;
  timings: PhaseTiming[];
}

type RunStage = (
  phase: "direct-tests" | "integration-tests",
  testFiles: string[],
) => Promise<TestStageResult>;

/** Step through `items` sequentially with accumulator `initial`, stopping as
 * soon as `step` decides a final result, or finishing with `onComplete`. */
export const runSteps = <Item, Acc, Result>(
  items: readonly Item[],
  initial: Acc,
  step: (item: Item, acc: Acc) => Promise<IterateStep<Acc, Result>>,
  onComplete: (acc: Acc) => Result | Promise<Result>,
): Promise<Result> =>
  iterateUntilAsync<{ acc: Acc; index: number }, Result>(
    { acc: initial, index: 0 },
    async ({ acc, index }) => {
      const item = items[index];
      if (item === undefined) {
        return { done: true, value: await onComplete(acc) };
      }
      const outcome = await step(item, acc);
      return outcome.done
        ? outcome
        : { done: false, next: { acc: outcome.next, index: index + 1 } };
    },
  );

/** Run the narrow direct tests first and spend time on integration tests only
 * when the direct tests did not detect the mutant. */
export const runTestStages = async (
  directTestFiles: string[],
  integrationTestFiles: string[],
  run: RunStage,
): Promise<TestStageResult> => {
  const direct =
    directTestFiles.length > 0
      ? await run("direct-tests", directTestFiles)
      : null;
  if (direct !== null && direct.status !== "survived") {
    return direct;
  }
  const directTimings = direct === null ? [] : direct.timings;
  if (integrationTestFiles.length > 0) {
    const integration = await run("integration-tests", integrationTestFiles);
    return {
      ...integration,
      timings: [...directTimings, ...integration.timings],
    };
  }
  return { detectedBy: null, status: "survived", timings: directTimings };
};
