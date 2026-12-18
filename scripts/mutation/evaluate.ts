import { resolve } from "@std/path";
import { withCleanup } from "#scripts/cleanup.ts";
import { type StateCell, stateCell } from "#scripts/fp.ts";
import { dim, yellow } from "#scripts/precommit/colors.ts";
import { projectRoot, rel } from "#scripts/project-root.ts";
import type { StaticAssetBuild } from "#scripts/static-assets/session.ts";
import { measureSpecBaseline, type SpecBaselineOutcome } from "./baseline.ts";
import {
  mutantTestEnv,
  runTests,
  type TestRunConfig,
  toStatus,
} from "./execution.ts";
import { applyMutant, generateMutants, type Mutant } from "./generate.ts";
import {
  type MutationPhase,
  measurePhase,
  type PhaseTiming,
  runTestStages,
  type StageOutcome,
  type TestStagePhase,
  type TestStageResult,
} from "./phases.ts";
import { type PlannedRun, timeLimit } from "./plan.ts";
import type { EvaluationStatus } from "./summary.ts";
import {
  createMutantTestState,
  type MutantTestStateResult,
} from "./test-state.ts";

interface MutantAssetHooks {
  rebuild(): Promise<boolean>;
  restore(): Promise<void>;
}

export interface FileMutationPlan {
  assets: MutantAssetHooks | null;
  directTestFiles: string[];
  file: string;
  mutants: Mutant[];
  original: string;
  rebuildTestState: boolean;
}

export interface SpecSuite {
  baselineLimit: StateCell<number | null>;
  files: readonly [string, ...string[]];
}

export interface BroadTestSuites {
  integrationTestFiles: string[];
  specs?: SpecSuite;
}

export type MutantEvaluation = StageOutcome<MutationPhase>;

export interface EvaluationDeps {
  createState: typeof createMutantTestState;
  runTests: typeof runTests;
  write(file: string, content: string): Promise<void>;
}

type FailedTestState = Exclude<MutantTestStateResult, { status: "ready" }>;

interface MutantRunContext {
  deps: EvaluationDeps;
  plan: FileMutationPlan;
  run: TestRunConfig;
  signal: AbortSignal;
}

const realDeps: EvaluationDeps = {
  createState: createMutantTestState,
  runTests,
  write: Deno.writeTextFile,
};

const detectedByKill = <Phase extends MutationPhase>(
  phase: Phase,
  status: EvaluationStatus,
): Phase | null => (status === "killed" ? phase : null);

const testStatus = (
  phase: TestStagePhase,
  result: Awaited<ReturnType<typeof runTests>>,
): TestStageResult => {
  const status = toStatus(result.outcome);
  return {
    detectedBy: detectedByKill(phase, status),
    ...(result.frozen === undefined ? {} : { frozen: result.frozen }),
    status,
    timings: [{ durationMs: result.durationMs, phase }],
  };
};

const confirmStateMutation = async (
  { deps, plan, run, signal }: MutantRunContext,
  failed: FailedTestState,
): Promise<EvaluationStatus> => {
  if (failed.status === "cancelled") return "cancelled";
  await deps.write(plan.file, plan.original);
  const baseline = await deps.createState(run.env, signal);
  if (baseline.status === "cancelled") return "cancelled";
  if (baseline.status === "failed") {
    throw new Error(
      `Mutant test-state build failed (${failed.message}), and ` +
        `the unmutated retry also failed (${baseline.message}).`,
    );
  }
  await baseline.state.cleanup();
  return "killed";
};

const confirmAssetMutation = async (
  { deps, plan, signal }: MutantRunContext,
  assets: MutantAssetHooks,
): Promise<EvaluationStatus> => {
  if (signal.aborted) return "cancelled";
  await deps.write(plan.file, plan.original);
  if (!(await assets.rebuild())) {
    throw new Error(
      `Browser bundle rebuild also failed for unmutated ${rel(plan.file)}.`,
    );
  }
  return "killed";
};

const testFilesStage = (
  { deps, run, signal }: MutantRunContext,
  phase: TestStagePhase,
  testFiles: string[],
  env: Record<string, string>,
): (() => Promise<TestStageResult>)[] => {
  if (testFiles.length === 0) return [];
  return [
    () => {
      const planned: readonly PlannedRun[] =
        run.plan === undefined
          ? [{ files: testFiles, ms: 0 }]
          : run.plan(testFiles);
      return runTestStages(
        planned.map(
          (plannedRun) => async () =>
            testStatus(
              phase,
              await deps.runTests(
                {
                  ...run,
                  env,
                  limitMs:
                    run.plan === undefined
                      ? run.limitMs
                      : timeLimit(plannedRun),
                  testFiles: [...plannedRun.files],
                },
                signal,
              ),
            ),
        ),
      );
    },
  ];
};

const establishSpecBaseline = async (
  { deps, plan, run, signal }: MutantRunContext,
  specs: SpecSuite,
  mutantText: string,
): Promise<SpecBaselineOutcome> => {
  const cached = specs.baselineLimit.get();
  if (cached !== null) return { limitMs: cached, ms: 0, status: "passed" };
  await deps.write(plan.file, plan.original);
  if (plan.assets) await plan.assets.restore();
  const measured = await measureSpecBaseline(
    specs.files,
    { env: run.env, signal },
    { runTest: deps.runTests },
  );
  if (measured.status !== "passed") return measured;
  specs.baselineLimit.write(measured.limitMs);
  console.log(
    dim(
      `\n  Spec baseline passed in ${Math.round(measured.ms)}ms ` +
        `(limit ${Math.round(measured.limitMs)}ms).`,
    ),
  );
  await deps.write(plan.file, mutantText);
  if (plan.assets && !(await plan.assets.rebuild())) {
    if (signal.aborted) return { status: "cancelled" };
    throw new Error(
      `Browser bundle rebuild failed while re-applying mutant for ${rel(plan.file)}.`,
    );
  }
  return measured;
};

const runSpecTestStage = async (
  context: MutantRunContext,
  specs: SpecSuite,
  env: Record<string, string>,
  mutantText: string,
): Promise<TestStageResult> => {
  const baseline = await establishSpecBaseline(context, specs, mutantText);
  if (baseline.status === "cancelled") {
    return { detectedBy: null, status: "cancelled", timings: [] };
  }
  if (baseline.status === "failed") {
    return {
      baselineFailure: baseline.failure,
      detectedBy: null,
      status: "cancelled",
      timings: [],
    };
  }
  return testStatus(
    "spec-tests",
    await context.deps.runTests(
      {
        ...context.run,
        env,
        limitMs: baseline.limitMs,
        testFiles: [...specs.files],
      },
      context.signal,
    ),
  );
};

interface BroadStageInput {
  broad: BroadTestSuites;
  context: MutantRunContext;
  mutantText: string;
}

const runBroadStages = async ({
  broad,
  context,
  mutantText,
}: BroadStageInput): Promise<TestStageResult> => {
  const { deps, plan, run, signal } = context;
  const { specs } = broad;
  const runWithEnv = (env: Record<string, string>): Promise<TestStageResult> =>
    runTestStages([
      ...testFilesStage(
        context,
        "integration-tests",
        broad.integrationTestFiles,
        env,
      ),
      ...(specs === undefined
        ? []
        : [() => runSpecTestStage(context, specs, env, mutantText)]),
    ]);
  if (!plan.rebuildTestState) {
    return runWithEnv(mutantTestEnv(run.env, false));
  }
  const measured = await measurePhase("test-state", () =>
    deps.createState(run.env, signal),
  );
  const state = measured.value;
  if (state.status !== "ready") {
    const status = await confirmStateMutation(context, state);
    return {
      detectedBy: detectedByKill("test-state", status),
      status,
      timings: [measured.timing],
    };
  }
  return await withCleanup(async () => {
    const tested = await runWithEnv(state.state.env);
    // Carry the batch's whole result: the timings are the only field this
    // stage adds. A field copied by hand can go missing.
    return { ...tested, timings: [measured.timing, ...tested.timings] };
  }, [() => state.state.cleanup()]);
};

const runMutantStages = (
  context: MutantRunContext,
  broad: BroadTestSuites,
  mutantText: string,
): Promise<TestStageResult> =>
  runTestStages([
    ...testFilesStage(
      context,
      "direct-tests",
      context.plan.directTestFiles,
      mutantTestEnv(context.run.env, context.plan.rebuildTestState),
    ),
    ...(broad.integrationTestFiles.length > 0 || broad.specs !== undefined
      ? [() => runBroadStages({ broad, context, mutantText })]
      : []),
  ]);

/** Run the plan's direct tests against the original text, with the same env
 * the mutants' direct stage uses. The reproof sweep runs this once per file
 * before its mutants: a suite that already fails distinguishes nothing, so a
 * red baseline must never read as a kill. */
export const evaluateOriginalTests = async (
  plan: FileMutationPlan,
  run: TestRunConfig,
  signal: AbortSignal,
  deps: Pick<EvaluationDeps, "runTests"> = realDeps,
): Promise<MutantEvaluation> =>
  testStatus(
    "direct-tests",
    await deps.runTests(
      {
        ...run,
        env: mutantTestEnv(run.env, plan.rebuildTestState),
        testFiles: plan.directTestFiles,
      },
      signal,
    ),
  );

export const evaluateMutantTests = async (
  plan: FileMutationPlan,
  mutant: Mutant,
  run: TestRunConfig,
  broad: BroadTestSuites,
  signal: AbortSignal,
  staticTimings: PhaseTiming[],
  deps: EvaluationDeps = realDeps,
): Promise<MutantEvaluation> => {
  const mutantText = applyMutant(plan.original, mutant);
  await deps.write(plan.file, mutantText);
  const context = { deps, plan, run, signal };
  const timings = stateCell<readonly PhaseTiming[]>(staticTimings);
  return withCleanup(async () => {
    try {
      if (plan.assets) {
        const measured = await measurePhase("asset-build", plan.assets.rebuild);
        const afterAssets = [...staticTimings, measured.timing];
        timings.write(afterAssets);
        if (!measured.value) {
          const status = await confirmAssetMutation(context, plan.assets);
          return {
            detectedBy: detectedByKill("asset-build", status),
            status,
            timings: afterAssets,
          };
        }
      }
      const stages = await runMutantStages(context, broad, mutantText);
      return { ...stages, timings: [...timings.get(), ...stages.timings] };
    } catch (error) {
      if (signal.aborted) {
        return {
          detectedBy: null,
          status: "cancelled",
          timings: [...timings.get()],
        };
      }
      throw error;
    }
  }, [
    () => deps.write(plan.file, plan.original),
    ...(plan.assets ? [plan.assets.restore] : []),
  ]);
};

const logFilePlan = (plan: FileMutationPlan, affectedCount: number): void => {
  if (plan.mutants.length === 0) {
    console.log(yellow(`  no mutable operators in ${rel(plan.file)}`));
    return;
  }
  const notes = [
    affectedCount > 0 ? `rebuilding ${affectedCount} bundle(s) per mutant` : "",
    `${plan.directTestFiles.length} direct test(s) first`,
    plan.rebuildTestState ? "shared mutant test state for integration" : "",
  ].filter((entry) => entry !== "");
  const note = dim(` (${notes.join("; ")})`);
  console.log(
    dim(`  ${rel(plan.file)}: ${plan.mutants.length} mutants`) + note,
  );
};

export const createFilePlan = async (
  rebuilder: StaticAssetBuild | null,
  stateBuilderFiles: Set<string> | null,
  exhaustive: boolean,
  file: string,
  directTestFiles: string[],
): Promise<FileMutationPlan> => {
  const original = await Deno.readTextFile(file);
  const affected = rebuilder ? await rebuilder.affected(file) : [];
  const assets =
    rebuilder && affected.length > 0
      ? {
          rebuild: () => rebuilder.rebuild(affected),
          restore: () => rebuilder.restore(affected),
        }
      : null;
  const plan = {
    assets,
    directTestFiles,
    file,
    mutants: generateMutants(original, file, exhaustive),
    original,
    rebuildTestState:
      stateBuilderFiles?.has(resolve(projectRoot, file)) ?? false,
  };
  logFilePlan(plan, affected.length);
  return plan;
};
