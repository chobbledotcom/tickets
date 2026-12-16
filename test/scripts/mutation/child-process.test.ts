import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import {
  denoExitCode,
  denoExitDetail,
} from "#scripts/mutation/child-process.ts";
import {
  stubChildProcess,
  stubDenoCommand,
} from "#test-utils/command-capture.ts";

const PARENT_KEY = "TICKETS_MUTATION_PARENT_ONLY";

const withParentVariable = async <T>(
  value: string,
  run: () => Promise<T>,
): Promise<T> => {
  const previous = Deno.env.get(PARENT_KEY);
  Deno.env.set(PARENT_KEY, value);
  try {
    return await run();
  } finally {
    if (previous === undefined) Deno.env.delete(PARENT_KEY);
    else Deno.env.set(PARENT_KEY, previous);
  }
};

it("an explicit child environment does not inherit removed parent values", () =>
  withParentVariable("must not leak", async () => {
    const options = {
      clearEnv: false,
      env: { TICKETS_MUTATION_CHILD_ONLY: "present" },
    };
    const code = await denoExitCode(
      [
        "eval",
        `Deno.exit(Deno.env.get("${PARENT_KEY}") === undefined && Deno.env.get("TICKETS_MUTATION_CHILD_ONLY") === "present" ? 0 : 1)`,
      ],
      options,
    );

    expect(code).toBe(0);
  }));

it("a child without an explicit environment inherits parent values", () =>
  withParentVariable("must inherit", async () => {
    const code = await denoExitCode([
      "eval",
      `Deno.exit(Deno.env.get("${PARENT_KEY}") === "must inherit" ? 0 : 1)`,
    ]);

    expect(code).toBe(0);
  }));

it("a captured child in its own group returns its exit code", async () => {
  const code = await denoExitCode(["eval", "Deno.exit(0)"], {
    signal: new AbortController().signal,
  });

  expect(code).toBe(0);
});

it("a child started with an already aborted signal is killed at once", async () => {
  const code = await denoExitCode(["eval", "setTimeout(() => {}, 60_000)"], {
    signal: AbortSignal.abort(),
  });

  expect(code).not.toBe(0);
});

it("aborting a captured child kills its whole process group at once", async () => {
  const controller = new AbortController();
  const running = denoExitCode(
    [
      "eval",
      "--allow-all",
      [
        "const child = new Deno.Command(Deno.execPath(), {",
        '  args: ["eval", "--allow-all", "setTimeout(() => {}, 60_000)"],',
        "}).spawn();",
        "await child.status;",
      ].join("\n"),
    ],
    { signal: controller.signal },
  );
  controller.abort();

  expect(await running).not.toBe(0);
});

it("cleans up the abort listener, process group, and streams when child status rejects", async () => {
  const controller = new AbortController();
  const statusError = new Error("status failed");
  const stderrStream = new ReadableStream<Uint8Array>({
    start(streamController) {
      setTimeout(() => streamController.error(new Error("stderr failed")), 0);
    },
  });
  using _command = stubDenoCommand(() => ({
    spawn: () =>
      stubChildProcess({
        pid: 42_424,
        status: Promise.reject(statusError),
        stderr: stderrStream as Deno.ChildProcess["stderr"],
        stdout: new Blob([]).stream() as Deno.ChildProcess["stdout"],
      }),
  }));
  using killStub = stub(Deno, "kill", (() => {}) as typeof Deno.kill);

  await expect(
    denoExitDetail(["eval", ""], { signal: controller.signal }),
  ).rejects.toBe(statusError);

  expect(killStub.calls.map(({ args }) => args)).toEqual([
    [-42_424, "SIGKILL"],
  ]);
  controller.abort();
  expect(killStub.calls).toHaveLength(1);
  await new Promise((resolve) => setTimeout(resolve, 10));
});
