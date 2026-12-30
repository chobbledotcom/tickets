/** Direct tests for the harness's crash report to the bug catcher. */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { config } from "#e2e/config.ts";
import { reportCrash, reportFailure } from "#e2e/sentry.ts";
import { sentrySdk } from "#shared/sentry-sdk.ts";
import { withEnv } from "#test-utils/env.ts";

const DSN = "https://key@bugs.example.test/2";

/** reportCrash never reads the client a real init returns, so a void is safe. */
const noopInit: typeof sentrySdk.init = () =>
  ({}) as ReturnType<typeof sentrySdk.init>;

/** Point config.sentryUrl at a value for one test scope, then restore it. */
const withSentryUrl = (value: string | undefined): Disposable => {
  const before = config.sentryUrl;
  config.sentryUrl = value;
  return {
    [Symbol.dispose]: () => {
      config.sentryUrl = before;
    },
  };
};

type SdkAnswers = {
  alreadyUp?: boolean;
  refused?: boolean;
  /** flush resolves false: the queue did not drain before the timeout. */
  unconfirmed?: boolean;
};

/** The four SDK seams reportCrash touches, stubbed for one call scope. */
const withStubbedSdk = (answers: SdkAnswers = {}) => {
  const stubs = {
    capture: stub(
      sentrySdk,
      "captureReport",
      answers.refused
        ? () => {
            throw new Error("transport refused");
          }
        : () => "stub-event-id",
    ),
    flush: stub(sentrySdk, "flush", () =>
      Promise.resolve(answers.unconfirmed !== true),
    ),
    init: stub(sentrySdk, "init", noopInit),
    initialized: stub(
      sentrySdk,
      "isInitialized",
      () => answers.alreadyUp === true,
    ),
  };
  return {
    ...stubs,
    [Symbol.dispose]: () => {
      for (const one of Object.values(stubs)) one.restore();
    },
  };
};

describe("reportCrash", () => {
  it("sends nothing without a configured DSN", async () => {
    using _url = withSentryUrl(undefined);
    using sdk = withStubbedSdk();

    await reportCrash("email sandbox e2e", "all", new Error("boom"));

    expect(sdk.init.calls).toHaveLength(0);
    expect(sdk.capture.calls).toHaveLength(0);
    expect(sdk.flush.calls).toHaveLength(0);
  });

  it("initializes the SDK and captures the exception itself", () =>
    withGitHubSentry(async (sdk, logs) => {
      const crash = new Error("the tunnel never came up");
      await reportCrash("payment sandbox e2e", "stripe", crash);

      expect(sdk.init.calls).toHaveLength(1);
      expect(sdk.init.calls[0]?.args[0]).toEqual({
        dsn: DSN,
        release: undefined,
      });
      expect(sdk.flush.calls).toHaveLength(1);
      const report = sdk.capture.calls[0]?.args[0];
      // The exception itself, so its stack groups the issue in the bug catcher.
      expect(report?.error).toBe(crash);
      expect(report?.fingerprint).toEqual([]);
      expect(report?.extra).toEqual({
        runUrl:
          "https://github.com/chobbledotcom/tickets/actions/runs/47266316110",
      });
      expect(report?.tags).toEqual({
        harness: "payment sandbox e2e",
        target: "stripe",
      });
      const lines = logs.calls.map((call) => String(call.args[0])).join("\n");
      assertStringIncludes(lines, "reported the crash to the bug catcher");
    }));

  it("does not re-initialize when the SDK is already up", async () => {
    using _url = withSentryUrl(DSN);
    using sdk = withStubbedSdk({ alreadyUp: true });

    await reportCrash("payment sandbox e2e", "free", new Error("boom"));

    expect(sdk.init.calls).toHaveLength(0);
    expect(sdk.capture.calls).toHaveLength(1);
  });

  it("warns and swallows when the report cannot be sent", async () => {
    using _url = withSentryUrl(DSN);
    using _sdk = withStubbedSdk({ refused: true });
    using warns = stub(console, "warn");

    await reportCrash("email sandbox e2e", "resend", new Error("boom"));

    const lines = warns.calls.map((call) => String(call.args[0])).join("\n");
    assertStringIncludes(lines, "failed to report to the bug catcher");
  });

  it("never claims delivery when the bug catcher does not confirm it", async () => {
    using _url = withSentryUrl(DSN);
    using sdk = withStubbedSdk({ unconfirmed: true });
    using warns = stub(console, "warn");
    using logs = stub(console, "log");

    await reportCrash("payment sandbox e2e", "sumup", new Error("boom"));

    expect(sdk.flush.calls).toHaveLength(1);
    const warnLines = warns.calls
      .map((call) => String(call.args[0]))
      .join("\n");
    assertStringIncludes(
      warnLines,
      "the bug catcher did not confirm the crash report",
    );
    const logLines = logs.calls.map((call) => String(call.args[0])).join("\n");
    assert(!logLines.includes("reported the crash to the bug catcher"));
  });
});

const withGitHubSentry = async (
  body: (
    sdk: ReturnType<typeof withStubbedSdk>,
    logs: ReturnType<typeof stub<typeof console, "log">>,
  ) => Promise<void>,
): Promise<void> => {
  using _url = withSentryUrl(DSN);
  using _env = withEnv({
    GITHUB_REPOSITORY: "chobbledotcom/tickets",
    GITHUB_RUN_ID: "47266316110",
    GITHUB_SERVER_URL: "https://github.com",
  });
  using sdk = withStubbedSdk();
  using logs = stub(console, "log");
  await body(sdk, logs);
};

describe("reportFailure", () => {
  it("sends nothing without a configured DSN", async () => {
    using _url = withSentryUrl(undefined);
    using sdk = withStubbedSdk();

    await reportFailure(
      "payment sandbox e2e",
      "stripe",
      "FAIL — stripe: the Cucumber run reported failures",
      ['complex-stripe: could not locate field "card number"'],
    );

    expect(sdk.init.calls).toHaveLength(0);
    expect(sdk.capture.calls).toHaveLength(0);
    expect(sdk.flush.calls).toHaveLength(0);
  });

  it("captures a grouped failure message with scenario details and run URL", () =>
    withGitHubSentry(async (sdk, logs) => {
      await reportFailure(
        "payment sandbox e2e",
        "stripe",
        "FAIL — stripe: the Cucumber run reported failures",
        [
          'complex-stripe: Error: could not locate field "card number"',
          "stripe-plan-pooled: Error: cloudflared tunnel failed",
        ],
      );

      expect(sdk.init.calls).toHaveLength(1);
      expect(sdk.flush.calls).toHaveLength(1);
      const report = sdk.capture.calls[0]?.args[0];
      expect(report).toEqual({
        error: undefined,
        extra: {
          failures:
            'complex-stripe: Error: could not locate field "card number"\nstripe-plan-pooled: Error: cloudflared tunnel failed',
          runUrl:
            "https://github.com/chobbledotcom/tickets/actions/runs/47266316110",
        },
        fingerprint: ["sandbox-e2e-failure", "payment sandbox e2e", "stripe"],
        message: "FAIL — stripe: the Cucumber run reported failures",
        tags: {
          harness: "payment sandbox e2e",
          target: "stripe",
        },
        transactionName: undefined,
      });
      const lines = logs.calls.map((call) => String(call.args[0])).join("\n");
      assertStringIncludes(lines, "reported the failure to the bug catcher");
    }));

  it("omits empty details and runUrl outside GitHub Actions", async () => {
    using _url = withSentryUrl(DSN);
    using _env = withEnv({
      GITHUB_REPOSITORY: undefined,
      GITHUB_RUN_ID: undefined,
      GITHUB_SERVER_URL: undefined,
    });
    using sdk = withStubbedSdk({ alreadyUp: true });

    await reportFailure("email sandbox e2e", "resend", "FAIL — resend");

    const report = sdk.capture.calls[0]?.args[0];
    expect(report?.extra).toEqual({});
  });
});
