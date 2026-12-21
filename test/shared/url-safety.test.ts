import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  isSafeServerFetchUrl,
  localDestinationOr,
  localDestinationPath,
  localDestinationUrlOrNull,
  validateSafeServerFetchUrl,
} from "#shared/url-safety.ts";

describe("url-safety", () => {
  it("keeps a local return link with a query and fragment", () => {
    const link = "/checkin/ticket-token?next=https%3A%2F%2Fexample.org#door";
    expect(localDestinationOr(link, "/admin")).toBe(link);
  });

  it("uses the local fallback for absent or unsafe return links", () => {
    for (const bad of [
      null,
      undefined,
      "",
      "admin/path",
      "http://[::1",
      "https://example.org/admin",
      "http://localhost/admin",
      "//localhost/admin",
      "///example.org",
      "/\\example.org",
      "/admin/..//example.org",
      "/%2fexample.org",
      "/admin/%5cexample.org",
      "/admin/%ZZ",
      "/admin/%0aheader",
      "/admin\r\nSet-Cookie: a=1",
    ]) {
      expect(localDestinationOr(bad, "/fallback"), String(bad)).toBe(
        "/fallback",
      );
    }
  });

  describe("isSafeServerFetchUrl accepts public https domains", () => {
    const safe = [
      "https://example.com/webhook",
      "https://hooks.example.org/path?x=1",
      "https://sub.domain.example.co.uk/",
      "https://app.example.net/path?x=1",
    ];
    for (const url of safe) {
      it(url, () => expect(isSafeServerFetchUrl(url)).toBe(true));
    }
  });

  describe("isSafeServerFetchUrl rejects unsafe URLs", () => {
    const unsafe = [
      "http://example.com/webhook", // not https
      "ftp://example.com/", // not https
      "not a url", // unparseable
      "https://example", // not a proper domain
      "https://localhost/hook",
      "https://example.com@localhost/hook",
      "https://example.com%2f@localhost/hook",
      "https://api.localhost/hook",
      "https://example.local/hook",
      "https://service.internal/hook",
      "https://metadata.google.internal/",
      "https://0.0.0.0/",
      "https://10.0.0.5/",
      "https://127.0.0.1/hook",
      "https://169.254.169.254/latest/meta-data", // cloud metadata
      "https://192.168.1.10/",
      "https://172.16.0.1/",
      "https://172.31.255.254/",
      "https://100.64.0.1/", // CGNAT
      "https://8.8.8.8/hook",
      "https://[2001:db8::1]/", // IPv6 literal
      "https://2001:db8::1/", // bare IPv6-like host fails as an IP literal before domain checks
      "https://[::1]/", // IPv6 loopback
      "https://[fe80::1]/", // IPv6 link-local
      "https://[fc00::1]/", // IPv6 unique-local
      "https://[fd12::1]/", // IPv6 unique-local
      "https://example.com./hook", // trailing dot: not a real public domain shape
    ];
    for (const url of unsafe) {
      it(url, () => expect(isSafeServerFetchUrl(url)).toBe(false));
    }
  });

  it("keeps host safety decisions stable when paths, credentials, and ports change", () => {
    const variants = [
      ["https://example.com", true],
      ["https://user:pass@example.com:8443/path?next=http://localhost", true],
      ["https://127.0.0.1", false],
      ["https://user:pass@127.0.0.1:8443/path?next=https://example.com", false],
      ["https://service.internal", false],
      ["https://user:pass@service.internal:8443/path", false],
    ] as const;

    for (const [url, expected] of variants) {
      expect(isSafeServerFetchUrl(url)).toBe(expected);
    }
  });

  describe("validateSafeServerFetchUrl", () => {
    const MESSAGE = "Webhook URL is not safe to fetch";

    it("returns null when no URL was provided", () => {
      expect(validateSafeServerFetchUrl(undefined, MESSAGE)).toBeNull();
    });

    it("returns null for a blank URL", () => {
      expect(validateSafeServerFetchUrl("", MESSAGE)).toBeNull();
    });

    it("returns null for a safe URL", () => {
      expect(
        validateSafeServerFetchUrl("https://example.com/hook", MESSAGE),
      ).toBeNull();
    });

    it("returns the given message for an unsafe URL", () => {
      expect(
        validateSafeServerFetchUrl("https://localhost/hook", MESSAGE),
      ).toBe(MESSAGE);
    });
  });

  describe("localDestinationUrlOrNull and localDestinationOr", () => {
    it("keeps local paths with query and hash", () => {
      const parsed = localDestinationUrlOrNull("/admin/ledger?tab=1#top");
      expect(parsed).not.toBeNull();
      expect(localDestinationPath(parsed!)).toBe("/admin/ledger?tab=1#top");
      expect(localDestinationOr("/admin/groups?a=1#b", "/admin")).toBe(
        "/admin/groups?a=1#b",
      );
    });

    it("rejects empty, foreign-origin, protocol-relative, backslash, and control-char inputs", () => {
      for (const bad of [
        null,
        undefined,
        "",
        "http://[::1",
        "https://evil.com/admin",
        "//evil.com/admin",
        "///evil.com/admin",
        "/\\evil.com/admin",
        "/admin\r\nSet-Cookie: a=1",
      ]) {
        expect(localDestinationUrlOrNull(bad), String(bad)).toBeNull();
        expect(localDestinationOr(bad, "/fallback"), String(bad)).toBe(
          "/fallback",
        );
      }
    });
  });
});
