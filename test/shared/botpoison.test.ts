import { expect } from "@std/expect";
import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import { verifyBotpoisonSolution } from "#shared/botpoison.ts";
import { type EnvScope, withEnv } from "#test-utils/env.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";

describe("verifyBotpoisonSolution", () => {
  let env: EnvScope;
  beforeEach(() => {
    env = withEnv({ BOTPOISON_SECRET_KEY: "sk_test_secret" });
  });

  afterEach(() => {
    env.dispose();
  });

  it("refuses an empty solution without a call to the API", async () => {
    using fetchStub = stubFetch(new Error("should not be called"));
    expect(await verifyBotpoisonSolution("")).toBe("refused");
    expect(fetchStub.calls.length).toBe(0);
  });

  it("reports verification as unavailable without a secret key", async () => {
    env.dispose();
    env = withEnv({ BOTPOISON_SECRET_KEY: undefined });
    using fetchStub = stubFetch(new Error("should not be called"));
    expect(await verifyBotpoisonSolution("solution-123")).toBe("unavailable");
    expect(fetchStub.calls.length).toBe(0);
  });

  it("posts the secret key and solution to the verify endpoint", async () => {
    let captured: { url: string; body: unknown } | null = null;
    using _fetch = stubFetch((url, init) => {
      captured = { body: JSON.parse(String(init?.body)), url };
      return Promise.resolve(new Response(JSON.stringify({ ok: true })));
    });

    const result = await verifyBotpoisonSolution("solution-123");

    expect(result).toBe("verified");
    expect(captured).toEqual({
      body: { secretKey: "sk_test_secret", solution: "solution-123" },
      url: "https://api.botpoison.com/verify",
    });
  });

  it("refuses the solution when the API rejects it", async () => {
    using _fetch = stubFetch(new Response(JSON.stringify({ ok: false })));
    expect(await verifyBotpoisonSolution("bad-solution")).toBe("refused");
  });

  for (const [reason, reply] of [
    ["HTTP error", () => new Response("error", { status: 500 })],
    ["network error", () => new Error("network down")],
    ["non-Error rejection", () => () => Promise.reject("boom")],
    ["invalid JSON", () => new Response("not json")],
    ["missing verdict", () => new Response("{}")],
    ["invalid verdict", () => new Response('{"ok":"true"}')],
  ] as const) {
    it(`reports an upstream failure for ${reason}`, async () => {
      using _fetch = stubFetch(reply());
      expect(await verifyBotpoisonSolution("solution-123")).toBe("failed");
    });
  }
});
