import { join } from "node:path";
import { failAfterCleanups } from "#scripts/cleanup.ts";
import { denoCommand, removeTree } from "#scripts/process.ts";
import { TEST_STATE_DIR_ENV } from "#test-utils/test-state-env.ts";

export interface MutantTestState {
  cleanup(): Promise<void>;
  env: Record<string, string>;
}

export type MutantTestStateResult =
  | { message: string; status: "failed" }
  | { status: "cancelled" }
  | { state: MutantTestState; status: "ready" };

interface StateBuilderOutput {
  code: number;
  stderr: string;
}

interface TestStateDeps {
  makeTempDir(): Promise<string>;
  remove(path: string): Promise<void>;
  run(
    dir: string,
    env: Record<string, string>,
    signal: AbortSignal,
  ): Promise<StateBuilderOutput>;
}

const realDeps: TestStateDeps = {
  makeTempDir: () => Deno.makeTempDir({ prefix: "tickets-mutant-state-" }),
  remove: removeTree,
  run: async (dir, env, signal) => {
    const output = await denoCommand(
      ["run", "-A", join(import.meta.dirname!, "build-test-state.ts"), dir],
      {
        clearEnv: true,
        env,
        signal,
        stderr: "piped",
        stdout: "null",
      },
    ).output();
    return {
      code: output.code,
      stderr: new TextDecoder().decode(output.stderr),
    };
  },
};

const runBuilder = async (
  dir: string,
  builderEnv: Record<string, string>,
  signal: AbortSignal,
  deps: TestStateDeps,
): Promise<StateBuilderOutput | null> => {
  try {
    return await deps.run(dir, builderEnv, signal);
  } catch (error) {
    if (signal.aborted) return null;
    return await failAfterCleanups(error, [() => deps.remove(dir)]);
  }
};

/** Build one state snapshot from the current mutant in a fresh process. Every
 * integration-test batch for that mutant receives the same read-only state. */
export const createMutantTestState = async (
  baseEnv: Record<string, string>,
  signal: AbortSignal,
  deps: TestStateDeps = realDeps,
): Promise<MutantTestStateResult> => {
  const dir = await deps.makeTempDir();
  const { [TEST_STATE_DIR_ENV]: _stateDir, ...builderEnv } = baseEnv;
  const output = await runBuilder(dir, builderEnv, signal, deps);
  if (output === null || signal.aborted) {
    await deps.remove(dir);
    return { status: "cancelled" };
  }
  if (output.code !== 0) {
    await deps.remove(dir);
    return { message: output.stderr.trim(), status: "failed" };
  }
  return {
    state: {
      cleanup: () => deps.remove(dir),
      env: { ...baseEnv, [TEST_STATE_DIR_ENV]: dir },
    },
    status: "ready",
  };
};
