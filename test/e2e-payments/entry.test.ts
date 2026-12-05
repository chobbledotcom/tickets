/** Direct tests for the shared harness failure boundary. */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { type Stub, spy, stub } from "@std/testing/mock";
import { config } from "#e2e/config.ts";
import { failRun, runHarness, sandboxAlerts } from "#e2e/entry.ts";
import { sentrySdk } from "#shared/sentry-sdk.ts";

/** Run one boundary call with the process exit status restored afterwards. */
const withExitCode = async (
  run: () => Promise<void>,
): Promise<number | undefined> => {
  const before = process.exitCode;
  try {
    await run();
    return typeof process.exitCode === "number" ? process.exitCode : undefined;
  } finally {
    process.exitCode = before;
  }
};

const loggedErrors = (errors: Stub): string =>
  errors.calls.map((call) => String(call.args[0])).join("\n");

describe("failRun", () => {
  test("reports the message and sets the failure status", async () => {
    using errors = stub(console, "error");
    const code = await withExitCode(() =>
      failRun("FAIL — resend: the provider said no"),
    );
    expect(code).toBe(1);
    assertStringIncludes(
      loggedErrors(errors),
      "FAIL — resend: the provider said no",
    );
  });

  test("invokes the failure alert callback and still sets exit status if it rejects", async () => {
    using _errors = stub(console, "error");
    const onFail = spy(() => Promise.resolve());
    const okCode = await withExitCode(() => failRun("FAIL — stripe", onFail));
    expect(okCode).toBe(1);
    expect(onFail.calls).toHaveLength(1);

    const rejectedCode = await withExitCode(() =>
      failRun("FAIL — stripe", () => Promise.reject(new Error("alert down"))),
    );
    expect(rejectedCode).toBe(1);
  });
});

describe("runHarness", () => {
  test("leaves a passing main alone", async () => {
    using errors = stub(console, "error");
    const crashes: unknown[] = [];
    const code = await withExitCode(() =>
      runHarness(
        () => Promise.resolve(),
        async (error) => {
          crashes.push(error);
        },
      ),
    );
    expect(code).toBe(undefined);
    expect(crashes).toHaveLength(0);
    expect(errors.calls).toHaveLength(0);
  });

  test("reports a crash, with the exception itself, and fails the run", async () => {
    using errors = stub(console, "error");
    const crashes: unknown[] = [];
    const crash = new Error("the tunnel never came up");
    const code = await withExitCode(() =>
      runHarness(
        () => Promise.reject(crash),
        async (error) => {
          crashes.push(error);
        },
      ),
    );
    expect(code).toBe(1);
    expect(crashes).toHaveLength(1);
    expect(crashes[0]).toBe(crash);
    assertStringIncludes(loggedErrors(errors), "the tunnel never came up");
    assertStringIncludes(loggedErrors(errors), "entry.test.ts");
  });

  test("still fails the run when the crash report itself rejects", async () => {
    using _errors = stub(console, "error");
    const code = await withExitCode(() =>
      runHarness(
        () => Promise.reject(new Error("the tunnel never came up")),
        () => Promise.reject(new Error("bug catcher unreachable")),
      ),
    );
    expect(code).toBe(1);
  });

  test("falls back to the message when the error carries no stack", async () => {
    using errors = stub(console, "error");
    const bare = new Error("bare message");
    delete bare.stack;
    const code = await withExitCode(() =>
      runHarness(
        () => Promise.reject(bare),
        () => Promise.resolve(),
      ),
    );
    expect(code).toBe(1);
    assertStringIncludes(loggedErrors(errors), "bare message");
    assert(!loggedErrors(errors).includes("entry.test.ts"));
  });

  test("stringifies a crash that is not an Error", async () => {
    using errors = stub(console, "error");
    const code = await withExitCode(() =>
      runHarness(
        () => Promise.reject("a plain string failure"),
        () => Promise.resolve(),
      ),
    );
    expect(code).toBe(1);
    assertStringIncludes(loggedErrors(errors), "a plain string failure");
  });
});

describe("sandboxAlerts", () => {
  test("notifies both Sentry and ntfy on planned failures and once on crashes", async () => {
    const prevNtfy = config.ntfyUrl;
    const prevSentry = config.sentryUrl;
    // single-assignment-ignore: overrides shared config snapshot for test scope
    config.ntfyUrl = "https://ntfy.example.test/topic";
    // single-assignment-ignore: overrides shared config snapshot for test scope
    config.sentryUrl = "https://key@bugs.example.test/2";
    using _logs = stub(console, "log");
    using _errors = stub(console, "error");
    using fetched = stub(globalThis, "fetch", () =>
      Promise.resolve(new Response("ok", { status: 200 })),
    );
    using _initialized = stub(sentrySdk, "isInitialized", () => true);
    using captured = stub(sentrySdk, "captureReport", () => "event-id");
    using _flushed = stub(sentrySdk, "flush", () => Promise.resolve(true));

    try {
      const alerts = sandboxAlerts("payment sandbox e2e", () => "stripe");
      await alerts.onFailure("FAIL — stripe", ["scenario: card not found"]);
      expect(fetched.calls).toHaveLength(1);
      expect(captured.calls).toHaveLength(1);
      expect(captured.calls[0]?.args[0]).toMatchObject({
        error: undefined,
        fingerprint: ["sandbox-e2e-failure", "payment sandbox e2e", "stripe"],
        message: "FAIL — stripe",
      });

      const crash = new Error("tunnel dead");
      const code = await withExitCode(() =>
        runHarness(() => Promise.reject(crash), alerts.onCrash),
      );
      expect(code).toBe(1);
      expect(fetched.calls).toHaveLength(2);
      expect(captured.calls).toHaveLength(2);
      expect(captured.calls[1]?.args[0].error).toBe(crash);
    } finally {
      // single-assignment-ignore: restores shared config snapshot after test
      config.ntfyUrl = prevNtfy;
      // single-assignment-ignore: restores shared config snapshot after test
      config.sentryUrl = prevSentry;
    }
  });
});
