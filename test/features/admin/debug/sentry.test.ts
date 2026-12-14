import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { expectIncludesAll, expectRedirect } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { resetSentry } from "#test-utils/sentry.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";

const SENTRY_DSN = "https://abc123@bugs.example.test/2";

const expectDebugRedirect = (response: Response): void => {
  expectRedirect(response, "/admin/debug");
  expect(response.headers.get("location")).toMatch(
    /^\/admin\/debug\?flash=[^&]+&form=debug-sentry-test#debug-sentry-test$/,
  );
};

const sendAcceptedSentryTest = async (
  env: Record<string, string> = {},
): Promise<{ requests: number; response: Response }> => {
  using _env = withEnv({ SENTRY_URL: SENTRY_DSN, ...env });
  using fetchStub = stubFetch(new Response(null, { status: 200 }));
  try {
    const { response } = await adminFormPost("/admin/debug/sentry");
    return { requests: fetchStub.calls.length, response };
  } finally {
    resetSentry();
  }
};

describeWithEnv("server (admin Sentry test)", { db: true }, () => {
  it("shows an inline test form when Sentry is configured", async () => {
    using _env = withEnv({ SENTRY_URL: SENTRY_DSN });
    const response = await adminGet("/admin/debug");
    const html = await response.text();
    expect(response.status).toBe(200);
    expectIncludesAll(html, [
      'action="/admin/debug/sentry"',
      'class="inline"',
      'id="debug-sentry-test"',
      ">Test Sentry</button>",
    ]);
  });

  it("hides the test form when Sentry is not configured", async () => {
    using _env = withEnv({ SENTRY_URL: undefined });
    const html = await (await adminGet("/admin/debug")).text();
    assertStringIncludes(html, "Sentry URL");
    assert(!html.includes('action="/admin/debug/sentry"'));
  });

  it("sends a tagged test error and confirms delivery", async () => {
    using _env = withEnv({ SENTRY_URL: SENTRY_DSN });
    const envelopes: string[] = [];
    using _fetchStub = stubFetch((_url, init) => {
      const body = init?.body;
      if (body === undefined || body === null) {
        throw new Error("Sentry request had no body");
      }
      envelopes.push(
        typeof body === "string"
          ? body
          : new TextDecoder().decode(body as BufferSource),
      );
      return new Response(null, { status: 200 });
    });
    try {
      const { response } = await adminFormPost("/admin/debug/sentry");
      expectDebugRedirect(response);
      expectFlash(response, "Sentry test sent.");
      // The exact values sendSentryTest (src/shared/sentry.ts) writes today —
      // keep these literals in sync with that source.
      expect(envelopes).toHaveLength(1);
      assertStringIncludes(
        envelopes[0] ?? "",
        "Test Sentry notification from the admin debug page.",
      );
      assertStringIncludes(envelopes[0] ?? "", '"source":"admin-debug"');
      assertStringIncludes(envelopes[0] ?? "", '"test":"true"');
    } finally {
      resetSentry();
    }
  });

  it("sends the diagnostic while the site is read-only", async () => {
    const { requests, response } = await sendAcceptedSentryTest({
      READ_ONLY_FROM: "2000-01-01T00:00:00Z",
    });
    expectDebugRedirect(response);
    expectFlash(response, "Sentry test sent.");
    expect(requests).toBe(1);
  });

  it("reports when Sentry is not configured", async () => {
    using _env = withEnv({ SENTRY_URL: undefined });
    try {
      const { response } = await adminFormPost("/admin/debug/sentry");
      expectDebugRedirect(response);
      expectFlash(
        response,
        "Sentry could not send the test. Check SENTRY_URL and try again.",
        false,
      );
    } finally {
      resetSentry();
    }
  });

  it("reports when Sentry rejects the test event", async () => {
    using _env = withEnv({ SENTRY_URL: SENTRY_DSN });
    using fetchStub = stubFetch(new Response(null, { status: 403 }));
    try {
      const { response } = await adminFormPost("/admin/debug/sentry");
      expectDebugRedirect(response);
      expectFlash(
        response,
        "Sentry could not send the test. Check SENTRY_URL and try again.",
        false,
      );
      expect(fetchStub.calls.length).toBe(1);
    } finally {
      resetSentry();
    }
  });
});
