import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  isStableSemver,
  parseJsrVersions,
  parseNpmVersions,
  replaceSpecifierVersion,
} from "#scripts/safe-upgrade-versions.ts";

describe("isStableSemver", () => {
  it("accepts plain major.minor.patch versions and rejects metadata or labels", () => {
    expect(isStableSemver("0.0.1")).toBe(true);
    expect(isStableSemver("12.34.56")).toBe(true);
    expect(isStableSemver("1.0.0-alpha.1")).toBe(false);
    expect(isStableSemver("1.0.0+build.1")).toBe(false);
    expect(isStableSemver("1.2")).toBe(false);
    expect(isStableSemver("created")).toBe(false);
    expect(isStableSemver("unpublished")).toBe(false);
    expect(isStableSemver("")).toBe(false);
  });
});

describe("parseNpmVersions", () => {
  it("parses stable versions from a real packument that carries time.unpublished", () => {
    const payload = {
      name: "example-pkg",
      time: {
        "0.5.0": { unexpected: true },
        "1.0.0": "2024-01-10T00:00:00.000Z",
        "1.1.0-beta.1": "2024-02-01T00:00:00.000Z",
        "1.1.0+build.1": "2024-02-02T00:00:00.000Z",
        "1.2.3": "2024-03-15T12:30:00.000Z",
        created: "2024-01-10T00:00:00.000Z",
        modified: "2024-03-15T12:30:00.000Z",
        unpublished: {
          name: "former-maintainer",
          time: "2024-01-20T00:00:00.000Z",
          versions: ["0.0.1"],
        },
      },
    };

    expect(parseNpmVersions(payload)).toEqual([
      { publishedAt: new Date("2024-01-10T00:00:00.000Z"), version: "1.0.0" },
      { publishedAt: new Date("2024-03-15T12:30:00.000Z"), version: "1.2.3" },
    ]);
  });

  it("throws when the npm payload lacks a time record", () => {
    expect(() => parseNpmVersions({ name: "broken" })).toThrow();
    expect(() => parseNpmVersions({ time: "not-a-record" })).toThrow();
  });
});

describe("parseJsrVersions", () => {
  it("parses an array of JSR version entries and skips prereleases", () => {
    const payload = [
      { createdAt: "2024-05-01T00:00:00.000Z", version: "1.0.0" },
      { createdAt: "2024-05-02T00:00:00.000Z", version: "1.1.0-rc.1" },
      { createdAt: "2024-05-03T00:00:00.000Z", version: "1.1.0" },
    ];

    expect(parseJsrVersions(payload)).toEqual([
      { publishedAt: new Date("2024-05-01T00:00:00.000Z"), version: "1.0.0" },
      { publishedAt: new Date("2024-05-03T00:00:00.000Z"), version: "1.1.0" },
    ]);
  });

  it("parses an object wrapper with items or an omitted items field", () => {
    expect(
      parseJsrVersions({
        items: [
          { createdAt: "2024-06-01T00:00:00.000Z", version: "2.0.0" },
          { createdAt: "2024-06-02T00:00:00.000Z", version: "2.1.0-beta.1" },
        ],
      }),
    ).toEqual([
      { publishedAt: new Date("2024-06-01T00:00:00.000Z"), version: "2.0.0" },
    ]);

    expect(parseJsrVersions({})).toEqual([]);
  });

  it("throws when the JSR payload matches neither response shape", () => {
    expect(() => parseJsrVersions("invalid")).toThrow();
    expect(() => parseJsrVersions({ items: [{ version: "1.0.0" }] })).toThrow();
  });
});

describe("replaceSpecifierVersion", () => {
  it("replaces only the version after the last @ even when the package name contains the same digits", () => {
    expect(replaceSpecifierVersion("npm:sqlite3@3", "5.0.0")).toBe(
      "npm:sqlite3@^5.0.0",
    );
    expect(replaceSpecifierVersion("jsr:@std/path@^1.0.0", "1.1.4")).toBe(
      "jsr:@std/path@^1.1.4",
    );
    expect(
      replaceSpecifierVersion("npm:@libsql/client@^0.17.2", "0.18.0"),
    ).toBe("npm:@libsql/client@^0.18.0");
  });

  it("uses mapSubprocessIo and replaceSpecifierVersion in safe-upgrade.ts", async () => {
    const source = await Deno.readTextFile("scripts/safe-upgrade.ts");
    expect(source).toContain("mapSubprocessIo(");
    expect(source).toContain("replaceSpecifierVersion(");
  });
});
