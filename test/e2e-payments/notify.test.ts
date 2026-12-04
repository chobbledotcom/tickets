/** Direct tests for the harness's ntfy failure alert. */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { config } from "#e2e/config.ts";
import { failureNotifier } from "#e2e/notify.ts";
import { withEnv } from "#test-utils/env.ts";

const NTFY_TOPIC_URL = "https://ntfy.example.test/secret-topic";

/** Point config.ntfyUrl at a value for one test scope, then restore it. */
const withNtfyUrl = (value: string | undefined): Disposable => {
  const before = config.ntfyUrl;
  // single-assignment-ignore: restores shared config snapshot after test
  config.ntfyUrl = value;
  return {
    [Symbol.dispose]: () => {
      // single-assignment-ignore: restores shared config snapshot after test
      config.ntfyUrl = before;
    },
  };
};

describe("failureNotifier", () => {
  it("sends nothing without a configured ntfy URL", async () => {
    using _url = withNtfyUrl(undefined);
    using fetched = stub(globalThis, "fetch", () =>
      Promise.resolve(new Response("ok")),
    );

    await failureNotifier("payment sandbox e2e")("stripe");

    expect(fetched.calls).toHaveLength(0);
  });

  it("posts title, warning tag, body, and Click URL when running in GitHub Actions", async () => {
    using _url = withNtfyUrl(NTFY_TOPIC_URL);
    using _env = withEnv({
      GITHUB_REPOSITORY: "chobbledotcom/tickets",
      GITHUB_RUN_ID: "47266316110",
      GITHUB_SERVER_URL: "https://github.com",
    });
    using logs = stub(console, "log");
    using fetched = stub(globalThis, "fetch", () =>
      Promise.resolve(new Response("ok", { status: 200 })),
    );

    await failureNotifier("payment sandbox e2e")("stripe");

    expect(fetched.calls).toHaveLength(1);
    const [url, init] = fetched.calls[0]!.args;
    expect(url).toBe(NTFY_TOPIC_URL);
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({
      Click:
        "https://github.com/chobbledotcom/tickets/actions/runs/47266316110",
      Tags: "warning",
      Title: "payment sandbox e2e: stripe failed",
    });
    expect(init?.body).toBe(
      "payment sandbox e2e (stripe) failed — see the CI job log/artifacts for details.",
    );
    const lines = logs.calls.map((call) => String(call.args[0])).join("\n");
    assertStringIncludes(lines, "notified ntfy of the failure");
  });

  it("omits the Click header outside GitHub Actions", async () => {
    using _url = withNtfyUrl(NTFY_TOPIC_URL);
    using _env = withEnv({
      GITHUB_REPOSITORY: undefined,
      GITHUB_RUN_ID: undefined,
      GITHUB_SERVER_URL: undefined,
    });
    using fetched = stub(globalThis, "fetch", () =>
      Promise.resolve(new Response("ok", { status: 200 })),
    );

    await failureNotifier("email sandbox e2e")("resend");

    expect(fetched.calls).toHaveLength(1);
    const [, init] = fetched.calls[0]!.args;
    expect(init?.headers).toEqual({
      Tags: "warning",
      Title: "email sandbox e2e: resend failed",
    });
  });

  it("warns without logging the topic URL when ntfy rejects the publish", async () => {
    using _url = withNtfyUrl(NTFY_TOPIC_URL);
    using warns = stub(console, "warn");
    using fetched = stub(globalThis, "fetch", () =>
      Promise.resolve(new Response("forbidden topic", { status: 403 })),
    );

    await failureNotifier("payment sandbox e2e")("sumup");

    expect(fetched.calls).toHaveLength(1);
    const lines = warns.calls.map((call) => String(call.args[0])).join("\n");
    assertStringIncludes(lines, "ntfy publish rejected: HTTP 403");
    assertStringIncludes(lines, "forbidden topic");
    assert(!lines.includes(NTFY_TOPIC_URL));
  });

  it("warns and swallows when fetch rejects", async () => {
    using _url = withNtfyUrl(NTFY_TOPIC_URL);
    using warns = stub(console, "warn");
    using _fetched = stub(globalThis, "fetch", () =>
      Promise.reject(new Error("network down")),
    );

    await failureNotifier("email sandbox e2e")("all");

    const lines = warns.calls.map((call) => String(call.args[0])).join("\n");
    assertStringIncludes(lines, "failed to notify ntfy: network down");
    assert(!lines.includes(NTFY_TOPIC_URL));
  });
});
