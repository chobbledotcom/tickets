import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";

describe("production-suite bundle smoke temp directory cleanup", () => {
  it("uses withTempDirectory with smoke.db instead of leaking Deno.makeTempFile", async () => {
    const source = await Deno.readTextFile(
      "scripts/production-suite/bundle-smoke.ts",
    );
    expect(source).toContain("withTempDirectory(");
    expect(source).toContain('prefix: "production-suite-smoke-"');
    expect(source).toContain('join(tempDir, "smoke.db")');
    expect(source).not.toContain("Deno.makeTempFile");
  });
});
