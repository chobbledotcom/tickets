import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  buildFrameAncestors,
  DOMAIN_PATTERN,
  parseEmbedHosts,
  validateEmbedHosts,
  validateHostPattern,
} from "#shared/embed-hosts.ts";

describe("embed-hosts", () => {
  describe("validateHostPattern", () => {
    it("accepts simple hostname", () => {
      expect(validateHostPattern("example.com")).toBeNull();
    });

    it("accepts subdomain hostname", () => {
      expect(validateHostPattern("sub.example.com")).toBeNull();
    });

    it("accepts wildcard subdomain", () => {
      expect(validateHostPattern("*.example.com")).toBeNull();
    });

    it("accepts deeply nested subdomain", () => {
      expect(validateHostPattern("a.b.c.example.com")).toBeNull();
    });

    it("accepts hostname with hyphens", () => {
      expect(validateHostPattern("my-site.example.com")).toBeNull();
    });

    it("rejects empty string", () => {
      expect(validateHostPattern("")).toBe("Empty host pattern");
    });

    it("rejects bare wildcard", () => {
      const result = validateHostPattern("*");
      assertStringIncludes(result ?? "", "Bare wildcard");
    });

    it("rejects hostname with port", () => {
      const result = validateHostPattern("example.com:8080");
      assertStringIncludes(result ?? "", "Invalid host pattern");
    });

    it("rejects hostname with protocol", () => {
      const result = validateHostPattern("https://example.com");
      assertStringIncludes(result ?? "", "Invalid host pattern");
    });

    it("rejects hostname with path", () => {
      const result = validateHostPattern("example.com/path");
      assertStringIncludes(result ?? "", "Invalid host pattern");
    });

    it("rejects hostname with spaces", () => {
      const result = validateHostPattern("example .com");
      assertStringIncludes(result ?? "", "Invalid host pattern");
    });

    it("rejects single label hostname", () => {
      const result = validateHostPattern("localhost");
      assertStringIncludes(result ?? "", "Invalid host pattern");
    });

    it("rejects double wildcard", () => {
      const result = validateHostPattern("**.example.com");
      assertStringIncludes(result ?? "", "Invalid host pattern");
    });

    it("rejects wildcard without dot prefix", () => {
      const result = validateHostPattern("*example.com");
      assertStringIncludes(result ?? "", "Invalid host pattern");
    });

    it("rejects uppercase characters", () => {
      const result = validateHostPattern("Example.com");
      assertStringIncludes(result ?? "", "Invalid host pattern");
    });
  });

  describe("DOMAIN_PATTERN", () => {
    it("matches simple hostname", () => {
      expect(DOMAIN_PATTERN.test("example.com")).toBe(true);
    });

    it("matches subdomain hostname", () => {
      expect(DOMAIN_PATTERN.test("sub.example.com")).toBe(true);
    });

    it("matches hostname with hyphens", () => {
      expect(DOMAIN_PATTERN.test("my-site.example.com")).toBe(true);
    });

    it("rejects single label", () => {
      expect(DOMAIN_PATTERN.test("localhost")).toBe(false);
    });

    it("rejects wildcard prefix", () => {
      expect(DOMAIN_PATTERN.test("*.example.com")).toBe(false);
    });

    it("rejects hostname with port", () => {
      expect(DOMAIN_PATTERN.test("example.com:8080")).toBe(false);
    });

    it("rejects hostname with path", () => {
      expect(DOMAIN_PATTERN.test("example.com/path")).toBe(false);
    });

    it("rejects uppercase characters", () => {
      expect(DOMAIN_PATTERN.test("Example.com")).toBe(false);
    });
  });

  describe("parseEmbedHosts", () => {
    it("parses comma-separated hosts", () => {
      const result = parseEmbedHosts("example.com, mysite.org");
      expect(result).toEqual(["example.com", "mysite.org"]);
    });

    it("trims whitespace", () => {
      const result = parseEmbedHosts("  example.com ,  mysite.org  ");
      expect(result).toEqual(["example.com", "mysite.org"]);
    });

    it("lowercases entries", () => {
      const result = parseEmbedHosts("Example.COM, MySite.ORG");
      expect(result).toEqual(["example.com", "mysite.org"]);
    });

    it("filters empty entries from trailing comma", () => {
      const result = parseEmbedHosts("example.com,");
      expect(result).toEqual(["example.com"]);
    });

    it("filters empty entries from leading comma", () => {
      const result = parseEmbedHosts(",example.com");
      expect(result).toEqual(["example.com"]);
    });

    it("returns empty array for empty string", () => {
      const result = parseEmbedHosts("");
      expect(result).toEqual([]);
    });

    it("returns empty array for whitespace only", () => {
      const result = parseEmbedHosts("   ");
      expect(result).toEqual([]);
    });
  });

  describe("validateEmbedHosts", () => {
    it("accepts valid comma-separated hosts", () => {
      expect(validateEmbedHosts("example.com, *.mysite.org")).toBeNull();
    });

    it("accepts single host", () => {
      expect(validateEmbedHosts("example.com")).toBeNull();
    });

    it("returns error for invalid host in list", () => {
      const result = validateEmbedHosts("example.com, *");
      assertStringIncludes(result ?? "", "Bare wildcard");
    });

    it("returns error for host with port", () => {
      const result = validateEmbedHosts("example.com:443");
      assertStringIncludes(result ?? "", "Invalid host pattern");
    });

    it("returns null for empty input (no hosts)", () => {
      expect(validateEmbedHosts("")).toBeNull();
    });
  });

  describe("buildFrameAncestors", () => {
    it("returns null for empty array", () => {
      expect(buildFrameAncestors([])).toBeNull();
    });

    it("builds frame-ancestors with single host", () => {
      expect(buildFrameAncestors(["example.com"])).toBe(
        "frame-ancestors 'self' example.com",
      );
    });

    it("builds frame-ancestors with multiple hosts", () => {
      expect(buildFrameAncestors(["example.com", "*.mysite.org"])).toBe(
        "frame-ancestors 'self' example.com *.mysite.org",
      );
    });
  });
});
