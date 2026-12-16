/**
 * The static gates: a Biome lint and then a `deno check`, cheapest first. A
 * mutant either gate rejects is killed without a `deno test` run, because a
 * build failure can never ship.
 *
 * Mutants go through the gates in isolated sibling copies, concurrently. The
 * limit follows the CPU count, is capped at `MAX_STATIC_JOBS`, and
 * `MUTATION_STATIC_JOBS` can lower it. A file with fewer than
 * `PARALLEL_STATIC_MIN_MUTANTS` mutants stays serial to avoid copy overhead.
 * The test runs start only after every gate result is reported, in mutant
 * order.
 *
 * No mutant is judged by a clock: a slow check or a long queue never counts as
 * a kill. A mutant is killed only when a gate rejects it or a test fails.
 */

import { dirname, join, relative, resolve, SEPARATOR } from "@std/path";
import { collectPages } from "#fp";
import { throwCollectedErrors, withCleanup } from "#scripts/cleanup.ts";
import { rethrowUnlessNotFound } from "#scripts/not-found.ts";
import { projectRoot } from "#scripts/project-root.ts";
import type { FileMutationPlan, MutantEvaluation } from "./evaluate.ts";
import type { StaticGate } from "./execution.ts";
import { applyMutant, type Mutant } from "./generate.ts";
import { copyStaticWorkspace } from "./isolation-state.ts";
import {
  type MutationPhase,
  measurePhase,
  type PhaseTiming,
  runSteps,
} from "./phases.ts";

const MAX_STATIC_JOBS = 4;
const PARALLEL_STATIC_MIN_MUTANTS = 3;

export interface StaticEvaluation extends MutantEvaluation {
  mutant: Mutant;
}

interface StaticRunConfig {
  abortSignal: AbortSignal;
  jobs: number;
  root: string;
  workerParent: string;
}

interface StaticDeps {
  copy(from: string, to: string): Promise<void>;
  now(): number;
  remove(path: string): Promise<void>;
  write(file: string, content: string): Promise<void>;
}

const realDeps: StaticDeps = {
  copy: copyStaticWorkspace,
  now: performance.now.bind(performance),
  remove: (path) => Deno.remove(path, { recursive: true }),
  write: Deno.writeTextFile,
};

export const defaultStaticJobs = (): number => {
  const configured = Number(Deno.env.get("MUTATION_STATIC_JOBS"));
  const cpuJobs = Math.max(1, navigator.hardwareConcurrency - 1);
  const requested =
    Number.isInteger(configured) && configured > 0 ? configured : cpuJobs;
  return Math.min(MAX_STATIC_JOBS, cpuJobs, requested);
};

const mappedFile = (root: string, workspace: string, file: string): string => {
  const path = relative(root, resolve(root, file));
  if (path === ".." || path.startsWith(`..${SEPARATOR}`)) {
    throw new Error(`Mutation target is outside its workspace: ${file}`);
  }
  return join(workspace, path);
};

const staticEvaluation = (
  mutant: Mutant,
  status: MutantEvaluation["status"],
  detectedBy: MutationPhase | null,
  timings: PhaseTiming[],
): StaticEvaluation => ({ detectedBy, mutant, status, timings });

const evaluateOne = async (
  context: StaticContext,
  mutant: Mutant,
  workspace: string,
): Promise<StaticEvaluation> => {
  const { config, deps, gates, plan } = context;
  // No clock of its own: a gate runs to completion, so a mutant is only ever
  // decided by what a gate actually said. The one abort left is cancellation.
  const signal = config.abortSignal;
  const file = mappedFile(config.root, workspace, plan.file);
  await deps.write(file, applyMutant(plan.original, mutant));
  return runSteps<StaticGate, PhaseTiming[], StaticEvaluation>(
    gates,
    [],
    async (gate, timings) => {
      try {
        const measured = await measurePhase(
          gate.phase,
          () => gate.exit(file, workspace, signal),
          deps.now,
        );
        const nextTimings = [...timings, measured.timing];
        return measured.value !== 0
          ? {
              done: true,
              value: staticEvaluation(
                mutant,
                "killed",
                gate.phase,
                nextTimings,
              ),
            }
          : { done: false, next: nextTimings };
      } catch (error) {
        if (signal.aborted) {
          return {
            done: true,
            value: staticEvaluation(mutant, "cancelled", null, timings),
          };
        }
        throw error;
      }
    },
    (timings) => staticEvaluation(mutant, "survived", null, timings),
  );
};

const serialStatic = (context: StaticContext): Promise<StaticEvaluation[]> => {
  const { config, deps, plan } = context;
  const restoreOriginal = (): Promise<void> =>
    deps.write(plan.file, plan.original);
  return withCleanup(
    () =>
      runAvailable(context, plan.mutants.entries(), config.root).then(
        (entries) => entries.map(([, evaluation]) => evaluation),
      ),
    [restoreOriginal],
  );
};

interface StaticContext {
  config: StaticRunConfig;
  deps: StaticDeps;
  gates: StaticGate[];
  plan: FileMutationPlan;
}

const runAvailable = (
  context: StaticContext,
  queue: IterableIterator<[number, Mutant]>,
  workspace: string,
): Promise<[number, StaticEvaluation][]> =>
  collectPages(queue, async (items) => {
    if (context.config.abortSignal.aborted) return { items: [], next: null };
    const next = items.next();
    if (next.done) return { items: [], next: null };
    const [index, mutant] = next.value;
    const evaluation = await evaluateOne(context, mutant, workspace);
    return { items: [[index, evaluation]], next: items };
  });

const removeWorkspaces = async (
  workspaces: string[],
  deps: StaticDeps,
): Promise<void> => {
  await waitForAll(
    workspaces.map((workspace) =>
      deps.remove(workspace).catch(rethrowUnlessNotFound),
    ),
  );
};

const waitForAll = async <T>(work: Promise<T>[]): Promise<T[]> => {
  const settled = await Promise.allSettled(work);
  const errors = settled.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  const values = settled.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );
  throwCollectedErrors(errors);
  return values;
};

export const evaluateStaticMutants = async (
  plan: FileMutationPlan,
  gates: StaticGate[],
  config: StaticRunConfig,
  deps: StaticDeps = realDeps,
): Promise<StaticEvaluation[]> => {
  const context = { config, deps, gates, plan };
  const jobs = Math.min(MAX_STATIC_JOBS, config.jobs, plan.mutants.length);
  if (jobs <= 1 || plan.mutants.length < PARALLEL_STATIC_MIN_MUTANTS) {
    return serialStatic(context);
  }

  const workspaces = Array.from({ length: jobs }, (_, index) =>
    join(config.workerParent, `static-${index + 1}`),
  );
  return withCleanup(async () => {
    await waitForAll(
      workspaces.map((workspace) => deps.copy(config.root, workspace)),
    );
    const stop = new AbortController();
    const workerConfig = {
      ...config,
      abortSignal: AbortSignal.any([config.abortSignal, stop.signal]),
    };
    const workerContext = { ...context, config: workerConfig };
    const queue = plan.mutants.entries();
    const perWorker = await waitForAll(
      workspaces.map((workspace) =>
        runAvailable(workerContext, queue, workspace).catch((error) => {
          stop.abort(error);
          throw error;
        }),
      ),
    );
    return perWorker
      .flat()
      .toSorted(([left], [right]) => left - right)
      .map(([, evaluation]) => evaluation);
  }, [() => removeWorkspaces(workspaces, deps)]);
};

export const staticWorkerParent = (): string => dirname(projectRoot);
