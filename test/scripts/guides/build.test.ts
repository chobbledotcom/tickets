import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";

describe("guide build publish ordering and cleanup", () => {
  it("publishes the built guide before writing the freshness baseline", async () => {
    const source = await Deno.readTextFile("scripts/guides/build.ts");
    const buildGuideIndex = source.indexOf("const buildGuide =");
    const buildGuideBody = source.slice(buildGuideIndex);
    const publishCall = buildGuideBody.indexOf("await publish(");
    const baselineCall = buildGuideBody.indexOf("await writeBaseline(");

    expect(publishCall).toBeGreaterThan(-1);
    expect(baselineCall).toBeGreaterThan(publishCall);
  });

  it("uses failAfterCleanups for backup restore in publish and tempDir cleanup in buildGuide", async () => {
    const source = await Deno.readTextFile("scripts/guides/build.ts");
    expect(source).toContain("() => Deno.rename(backup, finalDir)");
    expect(source).toContain("() => removeTreeIfPresent(tempDir)");
    const cleanups = [...source.matchAll(/failAfterCleanups\(/g)];
    expect(cleanups).toHaveLength(2);
  });
});
