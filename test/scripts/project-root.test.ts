import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { projectRoot, rel, toDisplayPath } from "#scripts/project-root.ts";

describe("projectRoot", () => {
  it("points at the folder holding the project's own config", async () => {
    const config = await Deno.readTextFile(`${projectRoot}/deno.json`);

    expect(JSON.parse(config).tasks.precommit).toBe(
      "deno run -A scripts/precommit.ts",
    );
  });
});

describe("toDisplayPath", () => {
  it("strips a leading ./ from a relative path", () => {
    expect(toDisplayPath("/base", "./src/index.ts")).toBe("src/index.ts");
  });

  it("leaves a bare relative path unchanged", () => {
    expect(toDisplayPath("/base", "src/index.ts")).toBe("src/index.ts");
  });

  it("shows an absolute path inside the base as base-relative", () => {
    expect(toDisplayPath("/base", "/base/src/index.ts")).toBe("src/index.ts");
  });

  it("renders the base itself as '.'", () => {
    expect(toDisplayPath("/base", "/base")).toBe(".");
  });

  it("keeps an absolute path that escapes the base", () => {
    expect(toDisplayPath("/base/sub", "/other/x.ts")).toBe("/other/x.ts");
  });

  it("keeps the parent directory itself (relative '..')", () => {
    expect(toDisplayPath("/base/sub", "/base")).toBe("/base");
  });

  it("does not treat a '..'-prefixed filename as escaping", () => {
    expect(toDisplayPath("/base", "/base/..cache.ts")).toBe("..cache.ts");
  });
});

describe("rel", () => {
  it("shows a file in the project as a project-relative path", () => {
    expect(rel(`${projectRoot}/src/example.ts`)).toBe("src/example.ts");
  });

  it("keeps a relative path unchanged", () => {
    expect(rel("src/example.ts")).toBe("src/example.ts");
  });

  it("keeps an absolute path from outside the project", () => {
    expect(rel("/elsewhere/example.ts")).toBe("/elsewhere/example.ts");
  });
});
