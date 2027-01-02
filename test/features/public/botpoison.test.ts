import { expect } from "@std/expect";
import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import { verifyBotpoisonSolution } from "#features/public/botpoison.ts";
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

  it("returns false for an empty solution without calling the API", async () => {
    using fetchStub = stubFetch(new Error("should not be called"));
    expect(await verifyBotpoisonSolution("")).toBe(false);
    expect(fetchStub.calls.length).toBe(0);
  });

  it("returns false when no secret key is configured", async () => {
    env.dispose();
    env = withEnv({ BOTPOISON_SECRET_KEY: undefined });
    using fetchStub = stubFetch(new Error("should not be called"));
    expect(await verifyBotpoisonSolution("solution-123")).toBe(false);
    expect(fetchStub.calls.length).toBe(0);
  });

  it("posts the secret key and solution to the verify endpoint", async () => {
    let captured: { url: string; body: unknown } | null = null;
    using _fetch = stubFetch((url, init) => {
      captured = { body: JSON.parse(String(init?.body)), url };
      return Promise.resolve(new Response(JSON.stringify({ ok: true })));
    });

    const result = await verifyBotpoisonSolution("solution-123");

    expect(result).toBe(true);
    expect(captured).toEqual({
      body: { secretKey: "sk_test_secret", solution: "solution-123" },
      url: "https://api.botpoison.com/verify",
    });
  });

  it("returns false when the API reports the solution is not ok", async () => {
    using _fetch = stubFetch(new Response(JSON.stringify({ ok: false })));
    expect(await verifyBotpoisonSolution("bad-solution")).toBe(false);
  });

  it("returns false on a non-OK HTTP status", async () => {
    using _fetch = stubFetch(new Response("error", { status: 500 }));
    expect(await verifyBotpoisonSolution("solution-123")).toBe(false);
  });

  it("returns false when the network request throws", async () => {
    using _fetch = stubFetch(new Error("network down"));
    expect(await verifyBotpoisonSolution("solution-123")).toBe(false);
  });

  it("returns false when the request rejects with a non-Error value", async () => {
    using _fetch = stubFetch(() => Promise.reject("boom"));
    expect(await verifyBotpoisonSolution("solution-123")).toBe(false);
  });

  it("returns false when the response body is not valid JSON", async () => {
    using _fetch = stubFetch(new Response("not json"));
    expect(await verifyBotpoisonSolution("solution-123")).toBe(false);
  });
});
