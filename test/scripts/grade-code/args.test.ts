import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { resolve } from "@std/path";
import { describe, it } from "@std/testing/bdd";
import { parseGradeArgs } from "#scripts/grade-code/cli.ts";
import { resolveTargets } from "#scripts/grade-code/targets.ts";
import { CLEAN_CODE, depsOver } from "./support.ts";

describe("parseGradeArgs", () => {
  it("fills the defaults", () => {
    const args = parseGradeArgs(["a.ts"]);
    expect(args.workers).toBe(4);
    expect(args.limit).toBe(0);
    expect(args.csv).toBeNull();
    expect(args.model).toBe("jev-1.13");
    expect(args.noJev).toBe(false);
    expect(args.targets).toEqual(["a.ts"]);
  });

  it("reads the flags", () => {
    const args = parseGradeArgs([
      "--no-jev",
      "--json",
      "--list-checks",
      "--workers",
      "7",
      "--limit",
      "3",
      "--csv",
      "out.csv",
      "--model",
      "jev-1.13-free",
    ]);
    expect(args.noJev).toBe(true);
    expect(args.json).toBe(true);
    expect(args.listChecks).toBe(true);
    expect(args.workers).toBe(7);
    expect(args.limit).toBe(3);
    expect(args.csv).toBe("out.csv");
    expect(args.model).toBe("jev-1.13-free");
  });

  it("refuses unknown options and bad numbers", () => {
    expect(() => parseGradeArgs(["--nope"])).toThrow("unknown option --nope");
    expect(() => parseGradeArgs(["--toString"])).toThrow(
      "unknown option --toString",
    );
    expect(() => parseGradeArgs(["--workers", "0"])).toThrow("--workers");
    expect(() => parseGradeArgs(["--limit", "x"])).toThrow("--limit");
    expect(() => parseGradeArgs(["--limit", "0"])).toThrow("--limit");
  });

  it("refuses a number with anything after its digits", () => {
    expect(() => parseGradeArgs(["--workers", "1.5"])).toThrow("--workers");
    expect(() => parseGradeArgs(["--limit", "2pages"])).toThrow("--limit");
  });
});

describe("resolveTargets", () => {
  const deps = depsOver({
    files: {
      "src/features/admin/a-page.ts": CLEAN_CODE,
      "src/features/admin/b-page.ts": CLEAN_CODE,
      "src/shared/dates.ts": CLEAN_CODE,
      "src/shared/db/site-pages.ts": CLEAN_CODE,
      "src/ui/client/nav.ts": CLEAN_CODE,
      "src/ui/templates/admin/dashboard.tsx": CLEAN_CODE,
    },
  });

  it("grades every module under src when no target is named", async () => {
    const resolved = await resolveTargets([], deps);
    expect(resolved.error).toBeNull();
    expect(resolved.targets).toEqual([
      "src/features/admin/a-page.ts",
      "src/features/admin/b-page.ts",
      "src/shared/dates.ts",
      "src/shared/db/site-pages.ts",
      "src/ui/client/nav.ts",
      "src/ui/templates/admin/dashboard.tsx",
    ]);
  });

  it("takes one file or a whole directory", async () => {
    const one = await resolveTargets(["src/shared/dates.ts"], deps);
    expect(one.targets).toEqual(["src/shared/dates.ts"]);
    const dir = await resolveTargets(["src/features"], deps);
    expect(dir.targets).toHaveLength(2);
  });

  it("normalizes a ./-prefixed or absolute target to its src/ spelling", async () => {
    const dotted = await resolveTargets(["./src/shared/dates.ts"], deps);
    expect(dotted.targets).toEqual(["src/shared/dates.ts"]);
    const absolute = await resolveTargets(
      [resolve("src/shared/dates.ts")],
      deps,
    );
    expect(absolute.targets).toEqual(["src/shared/dates.ts"]);
    const dottedDir = await resolveTargets(["./src/features"], deps);
    expect(dottedDir.targets).toEqual([
      "src/features/admin/a-page.ts",
      "src/features/admin/b-page.ts",
    ]);
  });

  it("grades a file once when two targets reach it", async () => {
    const both = await resolveTargets(
      ["src/features/admin", "src/features/admin/a-page.ts"],
      deps,
    );
    expect(both.targets).toEqual([
      "src/features/admin/a-page.ts",
      "src/features/admin/b-page.ts",
    ]);
  });

  it("refuses paths outside src and paths that do not read", async () => {
    assertStringIncludes(
      (await resolveTargets(["scripts/x.ts"], deps)).error ?? "",
      "not under src/",
    );
    assertStringIncludes(
      (await resolveTargets(["src/../scripts"], deps)).error ?? "",
      "not under src/",
    );
    assertStringIncludes(
      (await resolveTargets(["src/nope.ts"], deps)).error ?? "",
      "cannot read",
    );
    const empty = await resolveTargets(
      ["src/features"],
      depsOver({ dirs: ["src/features"], files: {} }),
    );
    expect(empty.error).toBe("no source files under src/features");
    const none = await resolveTargets([], depsOver({ files: {} }));
    expect(none.error).toBe("cannot read src");
  });
});
