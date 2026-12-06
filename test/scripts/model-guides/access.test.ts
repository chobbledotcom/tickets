import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { denoGuideAccess } from "#scripts/model-guides/access.ts";

describe("denoGuideAccess", () => {
  it("reads a repository file", async () => {
    expect(await denoGuideAccess.read("deno.json")).toContain(
      '"name": "tickets"',
    );
  });
});
