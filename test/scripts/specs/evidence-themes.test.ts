import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  defineThemeReader,
  EVIDENCE_THEMES_ENV,
  evidenceThemesEnv,
  readEvidenceTheme,
} from "#scripts/specs/evidence/themes.ts";
import { withEnv } from "#test-utils/env.ts";

describe("evidence themes", () => {
  it("returns empty CSS when no theme directory is configured", async () => {
    const read = defineThemeReader(
      () => Promise.reject(new Error("should not read")),
      () => undefined,
    );
    expect(await read("my-capture")).toBe("");
  });

  it("reads the capture CSS file from the configured directory", async () => {
    const read = defineThemeReader(
      (path) => Promise.resolve(`/* ${path} */`),
      () => "/tmp/themes",
    );
    expect(await read("my-capture")).toBe("/* /tmp/themes/my-capture.css */");
  });

  it("names the missing file when a capture theme does not exist", async () => {
    const read = defineThemeReader(
      () => Promise.reject(new Deno.errors.NotFound("missing")),
      () => "/tmp/themes",
    );
    await expect(read("my-capture")).rejects.toThrow(
      "No evidence theme for my-capture: /tmp/themes/my-capture.css does not exist",
    );
  });

  it("rethrows non-NotFound read errors", async () => {
    const read = defineThemeReader(
      () => Promise.reject(new Error("disk failure")),
      () => "/tmp/themes",
    );
    await expect(read("my-capture")).rejects.toThrow("disk failure");
  });

  it("reads the theme directory from the environment", async () => {
    using _unset = withEnv({ [EVIDENCE_THEMES_ENV]: undefined });
    expect(await readEvidenceTheme("my-capture")).toBe("");
    expect(evidenceThemesEnv()).toEqual({});

    using _set = withEnv({ [EVIDENCE_THEMES_ENV]: "/tmp/themes" });
    expect(evidenceThemesEnv()).toEqual({
      [EVIDENCE_THEMES_ENV]: "/tmp/themes",
    });
  });
});
