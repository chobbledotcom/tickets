import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { createMutantTestState } from "#scripts/mutation/test-state.ts";
import {
  captureCommands,
  stubDenoCommand,
} from "#test-utils/command-capture.ts";
import { TEST_STATE_DIR_ENV } from "#test-utils/test-state-env.ts";

describe("mutant test state", () => {
  const setup = (exit: number) => {
    const removed: string[] = [];
    const seenEnvs: Record<string, string>[] = [];
    let builds = 0;
    const deps = {
      makeTempDir: () => Promise.resolve("/tmp/mutant-state"),
      remove: (path: string) => {
        removed.push(path);
        return Promise.resolve();
      },
      run: (_dir: string, env: Record<string, string>) => {
        builds += 1;
        seenEnvs.push(env);
        return Promise.resolve({ code: exit, stderr: "builder failed" });
      },
    };
    return { builds: () => builds, deps, removed, seenEnvs };
  };

  it("builds once and returns an isolated environment with cleanup", async () => {
    const state = setup(0);
    const result = await createMutantTestState(
      { KEEP: "yes", [TEST_STATE_DIR_ENV]: "/old" },
      new AbortController().signal,
      state.deps,
    );
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("Expected ready state");
    expect(state.builds()).toBe(1);
    expect(state.seenEnvs).toEqual([{ KEEP: "yes" }]);
    expect(result.state.env).toEqual({
      KEEP: "yes",
      [TEST_STATE_DIR_ENV]: "/tmp/mutant-state",
    });
    await result.state.cleanup();
    expect(state.removed).toEqual(["/tmp/mutant-state"]);
  });

  it("removes a failed build", async () => {
    const state = setup(1);
    expect(
      await createMutantTestState({}, new AbortController().signal, state.deps),
    ).toEqual({ message: "builder failed", status: "failed" });
    expect(state.removed).toEqual(["/tmp/mutant-state"]);
  });

  it("classifies an aborted build and removes it", async () => {
    const state = setup(0);
    const controller = new AbortController();
    controller.abort();
    state.deps.run = () =>
      Promise.reject(new DOMException("Stopped", "AbortError"));
    expect(
      await createMutantTestState({}, controller.signal, state.deps),
    ).toEqual({ status: "cancelled" });
    expect(state.removed).toEqual(["/tmp/mutant-state"]);
  });

  it("surfaces an abort error when its signal was not aborted", async () => {
    const state = setup(0);
    state.deps.run = () =>
      Promise.reject(new DOMException("Stopped", "AbortError"));
    await expect(
      createMutantTestState({}, new AbortController().signal, state.deps),
    ).rejects.toThrow("Stopped");
    expect(state.removed).toEqual(["/tmp/mutant-state"]);
  });

  it("surfaces infrastructure errors after cleanup", async () => {
    const state = setup(0);
    await expect(
      createMutantTestState({}, new AbortController().signal, {
        ...state.deps,
        run: () => Promise.reject(new Error("spawn failed")),
      }),
    ).rejects.toThrow("spawn failed");
    expect(state.removed).toEqual(["/tmp/mutant-state"]);
  });

  for (const [label, code] of [
    ["non-zero", 143],
    ["zero", 0],
  ] as const) {
    it(`classifies a ${label} exit after abort as cancelled and removes the directory`, async () => {
      const state = setup(0);
      const controller = new AbortController();
      const result = await createMutantTestState({}, controller.signal, {
        ...state.deps,
        run: () => {
          controller.abort();
          return Promise.resolve({ code, stderr: "" });
        },
      });
      expect(result).toEqual({ status: "cancelled" });
      expect(state.removed).toEqual(["/tmp/mutant-state"]);
    });
  }

  it("preserves both builder and cleanup errors in an AggregateError", async () => {
    const state = setup(0);
    const runError = new Error("spawn failed");
    const removeError = new Error("remove failed");
    const thrown = await createMutantTestState(
      {},
      new AbortController().signal,
      {
        ...state.deps,
        remove: () => Promise.reject(removeError),
        run: () => Promise.reject(runError),
      },
    ).catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(AggregateError);
    expect((thrown as AggregateError).errors).toEqual([runError, removeError]);
  });

  it("runs the state builder in a fresh process and cleans its directory", async () => {
    const captured = captureCommands();
    const removed: Array<{ options?: Deno.RemoveOptions; path: string | URL }> =
      [];
    using _temp = stub(Deno, "makeTempDir", () =>
      Promise.resolve("/tmp/real-mutant-state"),
    );
    using _remove = stub(Deno, "remove", (path, options) => {
      removed.push(options ? { options, path } : { path });
      return Promise.resolve();
    });
    using _command = stubDenoCommand(captured.Command);
    const result = await createMutantTestState(
      { KEEP: "yes", [TEST_STATE_DIR_ENV]: "/stale" },
      new AbortController().signal,
    );
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("Expected ready state");
    expect(captured.commands).toHaveLength(1);
    expect(captured.commands[0]?.command).toBe(Deno.execPath());
    expect(captured.commands[0]?.options.args?.slice(0, 2)).toEqual([
      "run",
      "-A",
    ]);
    expect(captured.commands[0]?.options.clearEnv).toBe(true);
    expect(captured.commands[0]?.options.env).toEqual({ KEEP: "yes" });
    expect(result.state.env[TEST_STATE_DIR_ENV]).toBe("/tmp/real-mutant-state");
    await result.state.cleanup();
    expect(removed).toEqual([
      { options: { recursive: true }, path: "/tmp/real-mutant-state" },
    ]);
  });
});
