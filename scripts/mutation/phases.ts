import { type IterateStep, iterateUntilAsync } from "#fp";
import type { BaselineFailure } from "./baseline.ts";
import type { EvaluationStatus, FrozenTestRun } from "./summary.ts";

export type MutationPhase =
  | "lint"
  | "type-check"
  | "asset-build"
  | "direct-tests"
  | "test-state"
  | "integration-tests"
  | "spec-tests";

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

export type TestStagePhase =
  | "direct-tests"
  | "integration-tests"
  | "spec-tests";

export type TestDetectionPhase = TestStagePhase | "test-state";

export interface StageOutcome<Phase extends MutationPhase> {
  /** Set when an on-demand stage baseline failed on unmutated code. */
  baselineFailure?: BaselineFailure;
  detectedBy: Phase | null;
  /** Set when the per-batch limit stopped a batch during this stage. */
  frozen?: FrozenTestRun;
  status: EvaluationStatus;
  timings: PhaseTiming[];
}

export type TestStageResult = StageOutcome<TestDetectionPhase>;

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

/** Run narrower test stages first and spend time on broader stages only when
 * earlier stages did not detect the mutant. */
export const runTestStages = (
  stages: readonly (() => Promise<TestStageResult>)[],
): Promise<TestStageResult> =>
  runSteps<() => Promise<TestStageResult>, PhaseTiming[], TestStageResult>(
    stages,
    [],
    async (runStage, timings) => {
      const outcome = await runStage();
      const combinedTimings = [...timings, ...outcome.timings];
      return outcome.status === "survived"
        ? { done: false, next: combinedTimings }
        : { done: true, value: { ...outcome, timings: combinedTimings } };
    },
    (timings) => ({ detectedBy: null, status: "survived", timings }),
  );
