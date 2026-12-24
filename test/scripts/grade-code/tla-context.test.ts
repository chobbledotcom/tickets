import { expect } from "@std/expect";
import { resolve } from "@std/path";
import { describe, it } from "@std/testing/bdd";
import { assertSpyCalls, spy, stub } from "@std/testing/mock";
import { denoCliDeps } from "#scripts/grade-code/cli.ts";
import { gradeCode } from "#scripts/grade-code/grade.ts";
import { extractTla } from "#scripts/grade-code/tla.ts";
import {
  approvedContextPath,
  readContextSource,
} from "#scripts/grade-code/tla-context.ts";
import { tempDir } from "#test-utils/files.ts";
import { declaration, tlaDeps } from "./tla-support.ts";

const assertContextRefusal = async (path: string) => {
  using reads = spy(Deno, "readTextFile");
  const deps = tlaDeps(declaration("model", [path]));
  deps.grade.readContext = readContextSource;
  const requests = spy(deps.grade.fetchText);
  deps.grade.fetchText = requests;
  const row = await gradeCode(
    deps.grade,
    {
      ctx: { aliases: [] },
      jev: { apiKey: "test", model: "test" },
    },
    "verification/Sample.tla",
  );
  expect(row.score).toBeNull();
  expect(row.error).toContain(path);
  expect(row.checks).toEqual({});
  expect(row.jev).toBeNull();
  assertSpyCalls(reads, 0);
  assertSpyCalls(requests, 0);
};

describe("declared TLA source context", () => {
  it("accepts declared source and top-level English model paths", () => {
    for (const path of [
      "src/shared/sample.ts",
      "src/ui/sample.tsx",
      "verification/Sample.tla",
      "verification/Sample.model",
    ]) {
      expect(approvedContextPath(path)).toBe(path);
    }
  });

  it("rejects escapes, hidden paths, data files, unsupported roots and noncanonical spellings", () => {
    for (const path of [
      "../src/file.ts",
      "src/../scripts/file.ts",
      "./src/file.ts",
      "src//file.ts",
      "src/.env.ts",
      "src/.private/file.ts",
      "src/file.sqlite",
      "src/file.json",
      "src/private.model",
      "verification/other/file.model",
      "scripts/file.js",
      "test/file.ts",
      "verification\\file.tla",
    ]) {
      expect(() => approvedContextPath(path)).toThrow(path);
    }
  });

  it("refuses forbidden context before attempting filesystem access", async () => {
    using stats = spy(Deno, "lstat");
    using reads = spy(Deno, "readTextFile");
    for (const path of [
      "test/scripts/grade-code/tla-support.ts",
      "/unavailable/private-source.ts",
      "../private-source.ts",
      ".env",
      "src/.credentials.ts",
      "src/private.sqlite",
      "test/private-source.ts",
    ]) {
      await expect(readContextSource(path)).rejects.toThrow(
        `Forbidden TLA review context: ${path}`,
      );
    }
    assertSpyCalls(stats, 0);
    assertSpyCalls(reads, 0);
  });

  it("preserves maintained model, helper and production context as complete one-based source evidence", async () => {
    const file = "verification/SealedOrder.tla";
    const deps = denoCliDeps().grade;
    const content = await deps.readFile(file);
    const facts = await extractTla(deps, file, content);
    expect(facts.sources.map((source) => source.file)).toEqual([
      file,
      ...facts.declaration.context,
    ]);
    expect(facts.sources.map((source) => source.file)).toContain(
      "verification/ModelRules.tla",
    );
    for (const source of facts.sources) {
      const original = await Deno.readTextFile(source.file);
      expect(source.lines.map((line) => line.line)).toEqual(
        original.split("\n").map((_text, index) => index + 1),
      );
      expect(source.lines.map((line) => line.text).join("\n")).toBe(original);
    }
    expect(facts.source.moduleName).toBe("SealedOrder");
    expect(facts.kind).toBe("tla-model");
  });

  it("reports a missing real context source without making a paid request", async () => {
    await assertContextRefusal("scripts/missing-grader-context.ts");
  });

  it("refuses context that has become a directory before reading or paying for it", async () => {
    using dir = tempDir();
    const path = "scripts/verify-models/sealed-order.ts";
    const lstat = Deno.lstat;
    // Redirect only this source's metadata to an isolated real directory.
    using _lstat = stub(Deno, "lstat", (candidate) =>
      lstat(
        [path, resolve(path)].includes(String(candidate))
          ? dir.path
          : candidate,
      ),
    );
    await assertContextRefusal(path);
  });
});
