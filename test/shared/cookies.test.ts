import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { parseCookies } from "#features/http/url.ts";
import {
  isSecureMode,
  resetEffectiveDomain,
  seedEffectiveDomainHost,
  setEffectiveDomainForTest,
} from "#shared/config.ts";
import {
  buildFlashCookie,
  buildSessionCookie,
  clearFlashCookie,
  clearSessionCookie,
  getSessionCookieName,
  parseFlashId,
  parseFlashValue,
} from "#shared/cookies.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

/** Assert common cookie attributes for dev (localhost) mode */
const expectDevCookieAttributes = (cookie: string) => {
  assertStringIncludes(cookie, "HttpOnly");
  assert(!cookie.includes("; Secure;"));
  expectIncludesAll(cookie, ["SameSite=Strict", "Path=/"]);
};

/** Assert common cookie attributes for secure (non-localhost) mode */
const expectSecureCookieAttributes = (cookie: string) => {
  expectIncludesAll(cookie, [
    "HttpOnly",
    "; Secure;",
    "SameSite=Strict",
    "Path=/",
  ]);
};

describe("isSecureMode", () => {
  afterEach(() => resetEffectiveDomain());

  it("returns true for non-localhost domains", () => {
    setEffectiveDomainForTest("example.com");
    expect(isSecureMode()).toBe(true);
  });

  it("returns false for localhost", () => {
    setEffectiveDomainForTest("localhost");
    expect(isSecureMode()).toBe(false);
  });

  it("returns false for loopback IP hosts", () => {
    setEffectiveDomainForTest("127.0.0.1");
    expect(isSecureMode()).toBe(false);

    setEffectiveDomainForTest("[::1]");
    expect(isSecureMode()).toBe(false);
  });
});

describe("getSessionCookieName", () => {
  afterEach(() => resetEffectiveDomain());

  it("returns __Host-session in secure mode", () => {
    setEffectiveDomainForTest("example.com");
    expect(getSessionCookieName()).toBe("__Host-session");
  });

  it("returns 'session' in dev mode", () => {
    setEffectiveDomainForTest("localhost");
    expect(getSessionCookieName()).toBe("session");
  });
});

describe("buildSessionCookie", () => {
  afterEach(() => resetEffectiveDomain());

  it("includes __Host-session in secure mode with all required attributes", () => {
    setEffectiveDomainForTest("example.com");
    const cookie = buildSessionCookie("test-token");
    assertStringIncludes(cookie, "__Host-session=test-token");
    expectSecureCookieAttributes(cookie);
    assertStringIncludes(cookie, "Max-Age=86400");
  });

  it("includes 'session' in dev mode without Secure flag", () => {
    setEffectiveDomainForTest("localhost");
    const cookie = buildSessionCookie("test-token");
    assertStringIncludes(cookie, "session=test-token");
    expectDevCookieAttributes(cookie);
    assertStringIncludes(cookie, "Max-Age=86400");
  });

  it("keeps loopback request hosts in dev cookie mode", () => {
    seedEffectiveDomainHost(new URL("http://127.0.0.1:38123/admin/"));
    const cookie = buildSessionCookie("test-token");
    assertStringIncludes(cookie, "session=test-token");
    expectDevCookieAttributes(cookie);
  });

  it("respects custom maxAge", () => {
    setEffectiveDomainForTest("example.com");
    const cookie = buildSessionCookie("test-token", { maxAge: 3600 });
    assertStringIncludes(cookie, "Max-Age=3600");
  });
});

describe("clearSessionCookie", () => {
  afterEach(() => resetEffectiveDomain());

  it("includes __Host-session in secure mode with Max-Age=0", () => {
    setEffectiveDomainForTest("example.com");
    const cookie = clearSessionCookie();
    assertStringIncludes(cookie, "__Host-session=");
    expectSecureCookieAttributes(cookie);
    assertStringIncludes(cookie, "Max-Age=0");
  });

  it("includes 'session' in dev mode without Secure flag", () => {
    setEffectiveDomainForTest("localhost");
    const cookie = clearSessionCookie();
    assertStringIncludes(cookie, "session=");
    expectDevCookieAttributes(cookie);
    assertStringIncludes(cookie, "Max-Age=0");
  });
});

describe("buildFlashCookie", () => {
  afterEach(() => resetEffectiveDomain());

  it("keys cookie name by flash ID", () => {
    setEffectiveDomainForTest("localhost");
    const cookie = buildFlashCookie("abc123", "Saved", true);
    expect(cookie).toMatch(/^flash_abc123=/);
  });

  it("encodes success message as JSON", () => {
    setEffectiveDomainForTest("localhost");
    const cookie = buildFlashCookie("abc123", "Saved", true);
    assertStringIncludes(
      cookie,
      encodeURIComponent(JSON.stringify({ m: "Saved", t: "s" })),
    );
  });

  it("encodes error message as JSON", () => {
    setEffectiveDomainForTest("localhost");
    const cookie = buildFlashCookie("abc123", "Failed", false);
    assertStringIncludes(
      cookie,
      encodeURIComponent(JSON.stringify({ m: "Failed", t: "e" })),
    );
  });

  it("encodes warning message as JSON", () => {
    setEffectiveDomainForTest("localhost");
    const cookie = buildFlashCookie("abc123", "Heads up", true, "7", "warning");
    assertStringIncludes(
      cookie,
      encodeURIComponent(JSON.stringify({ m: "Heads up", r: "7", t: "w" })),
    );
  });

  it("sets short Max-Age", () => {
    setEffectiveDomainForTest("localhost");
    const cookie = buildFlashCookie("abc123", "Saved", true);
    assertStringIncludes(cookie, "Max-Age=10");
  });

  it("embeds the form re-fill token when provided", () => {
    setEffectiveDomainForTest("localhost");
    const cookie = buildFlashCookie(
      "abc123",
      "Saved",
      true,
      "res-1",
      undefined,
      "stash-token",
    );
    assertStringIncludes(
      cookie,
      encodeURIComponent(
        JSON.stringify({ f: "stash-token", m: "Saved", r: "res-1", t: "s" }),
      ),
    );
  });
});

describe("clearFlashCookie", () => {
  afterEach(() => resetEffectiveDomain());

  it("clears the keyed cookie with Max-Age=0", () => {
    setEffectiveDomainForTest("localhost");
    const cookie = clearFlashCookie("abc123");
    expect(cookie).toMatch(/^flash_abc123=/);
    assertStringIncludes(cookie, "Max-Age=0");
  });
});

describe("parseFlashValue", () => {
  it("parses success flash value", () => {
    const encoded = JSON.stringify({ m: "Listing created", t: "s" });
    expect(parseFlashValue(encoded)).toEqual({
      error: undefined,
      formToken: undefined,
      info: undefined,
      result: undefined,
      success: "Listing created",
      warning: undefined,
    });
  });

  it("parses error flash value", () => {
    const encoded = JSON.stringify({ m: "Something went wrong", t: "e" });
    expect(parseFlashValue(encoded)).toEqual({
      error: "Something went wrong",
      formToken: undefined,
      info: undefined,
      result: undefined,
      success: undefined,
      warning: undefined,
    });
  });

  it("parses info flash value", () => {
    const encoded = JSON.stringify({ m: "You've unsubscribed", t: "i" });
    expect(parseFlashValue(encoded)).toEqual({
      error: undefined,
      formToken: undefined,
      info: "You've unsubscribed",
      result: undefined,
      success: undefined,
      warning: undefined,
    });
  });

  it("parses warning flash value", () => {
    const encoded = JSON.stringify({ m: "Short by 1", t: "w" });
    expect(parseFlashValue(encoded)).toEqual({
      error: undefined,
      formToken: undefined,
      info: undefined,
      result: undefined,
      success: undefined,
      warning: "Short by 1",
    });
  });

  it("decodes URL-encoded values", () => {
    const encoded = encodeURIComponent(
      JSON.stringify({ m: "Hello world", t: "s" }),
    );
    expect(parseFlashValue(encoded)).toEqual({
      error: undefined,
      formToken: undefined,
      info: undefined,
      result: undefined,
      success: "Hello world",
      warning: undefined,
    });
  });

  it("parses flash with result", () => {
    const encoded = JSON.stringify({ m: "Created", r: "abc123", t: "s" });
    expect(parseFlashValue(encoded)).toEqual({
      error: undefined,
      formToken: undefined,
      info: undefined,
      result: "abc123",
      success: "Created",
      warning: undefined,
    });
  });

  it("surfaces the form re-fill token when present", () => {
    const encoded = JSON.stringify({ f: "stash-token", m: "Failed", t: "e" });
    expect(parseFlashValue(encoded)?.formToken).toBe("stash-token");
  });

  it("returns null for malformed flash values", () => {
    expect(parseFlashValue("invalid")).toBeNull();
    expect(parseFlashValue("%E0%A4%A")).toBeNull();
    expect(parseFlashValue(JSON.stringify({ m: "Bad", t: "x" }))).toBeNull();
    expect(
      parseFlashValue(JSON.stringify({ extra: 1, m: "Bad", t: "s" })),
    ).toBeNull();
    expect(
      parseFlashValue(JSON.stringify({ f: "", m: "Bad", t: "e" })),
    ).toBeNull();
    expect(
      parseFlashValue(JSON.stringify({ m: "Bad", r: "", t: "s" })),
    ).toBeNull();
  });
});

describe("parseFlashId", () => {
  it("accepts safe flash ids", () => {
    for (const id of ["a1b2", "abc123", "t001", "a_b-1", "x".repeat(32)]) {
      expect(parseFlashId(id)).toBe(id);
    }
  });

  it("rejects unsafe or oversized flash ids", () => {
    for (const id of [
      null,
      "",
      "a;Path=/",
      "a=b",
      "../x",
      "a b",
      "x".repeat(33),
    ]) {
      expect(parseFlashId(id)).toBeNull();
    }
  });
});

describe("parseCookies", () => {
  const reqWithCookies = (cookie: string) =>
    new Request("http://localhost/", { headers: { cookie } });

  it("parses simple key=value pairs", () => {
    const cookies = parseCookies(reqWithCookies("session=abc; lang=en"));
    expect(cookies.get("session")).toBe("abc");
    expect(cookies.get("lang")).toBe("en");
  });

  it("returns empty map for no cookie header", () => {
    const cookies = parseCookies(new Request("http://localhost/"));
    expect(cookies.size).toBe(0);
  });

  it("preserves equals signs in cookie values", () => {
    const cookies = parseCookies(
      reqWithCookies("token=eyJhbGci.payload.sig=="),
    );
    expect(cookies.get("token")).toBe("eyJhbGci.payload.sig==");
  });

  it("handles URI-encoded flash cookie values", () => {
    const payload = encodeURIComponent(JSON.stringify({ m: "Saved", t: "s" }));
    const cookies = parseCookies(reqWithCookies(`flash_abc=${payload}`));
    expect(cookies.get("flash_abc")).toBe(payload);
  });
});
