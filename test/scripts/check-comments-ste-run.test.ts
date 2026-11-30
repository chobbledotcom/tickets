import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { join } from "@std/path";
import { describe, it as test } from "@std/testing/bdd";
import {
  commentSteRatchet,
  readCommentFiles,
} from "#scripts/check-comments/ste-run.ts";
import type { Registry } from "#scripts/check-runner.ts";
import { checkScriptRun } from "#test-utils/check-script.ts";

describe("comment language baseline", () => {
  const run = checkScriptRun();

  test("records only files with findings, one count per rule, in scan order", async () => {
    await run.write("src/b.ts", "// don't ship. It can't wait.\n");
    await run.write("src/c.ts", "// Ship it; now.\n");
    await run.write("src/d.ts", "// Ship it.\n");

    const baseline = await (await commentSteRatchet(run.path)).fresh();

    expect(baseline).toEqual({
      [join(run.path, "src/b.ts")]: { contraction: 2 },
      [join(run.path, "src/c.ts")]: { semicolon: 1 },
    });
    expect(Object.keys(baseline)).toEqual([
      join(run.path, "src/b.ts"),
      join(run.path, "src/c.ts"),
    ]);
  });
});
describe("comment language scan", () => {
  const run = checkScriptRun();

  test("reads the published documentation barrels", async () => {
    await run.write("src/doc.ts", "// don't ship this.\n");
    await run.write("src/docs/notes.ts", "// simply wait.\n");

    const files = await readCommentFiles(run.path);

    expect(files.map(({ file }) => file)).toEqual([
      join(run.path, "src/doc.ts"),
      join(run.path, "src/docs/notes.ts"),
    ]);
  });

  test("leaves shipped migrations, built bundles, and JavaScript out", async () => {
    await run.write(
      "src/db/migrations/2062-01-01_note.ts",
      "// don't ship this.\n",
    );
    await run.write("src/ui/static/bundle.js", "// simply wait.\n");
    await run.write("src/ui/client/legacy.js", "// simply wait.\n");

    expect(await readCommentFiles(run.path)).toEqual([]);
  });
});

describe("comment language check shell", () => {
  const run = checkScriptRun();

  const baselinePath = (): string => join(run.path, "baseline.json");

  const writeBaselineFile = async (baseline: Registry): Promise<void> =>
    await Deno.writeTextFile(baselinePath(), JSON.stringify(baseline));

  const scan = async (): Promise<Registry> =>
    await (await commentSteRatchet(run.path)).fresh();

  /** Run the check over the temp tree against `baseline`. */
  const runCommentSteCheck = async (baseline: Registry): Promise<number> =>
    await (await commentSteRatchet(run.path)).run(baseline, run.output);

  test("a risen finding names its file, line, and rule", async () => {
    await run.write("src/a.ts", "// don't ship this.\n");
    await writeBaselineFile({});

    const code = await runCommentSteCheck({});

    expect(code).toBe(1);
    expect(
      run.errors.some((line) =>
        line.includes(`${join(run.path, "src/a.ts")}:1 [contraction]: "don't"`),
      ),
    ).toBe(true);
    expect(run.errors.some((line) => line.includes("1 comment-language"))).toBe(
      true,
    );
  });

  test("a held finding stays quiet and reports success", async () => {
    await run.write("src/a.ts", "// don't ship this.\n");
    await writeBaselineFile(await scan());

    const code = await runCommentSteCheck(await scan());

    expect(code).toBe(0);
    assertStringIncludes(
      run.logs[0] ?? "",
      "holds no comment-language finding",
    );
  });

  test("a fallen count asks for --update and fails until it is recorded", async () => {
    await run.write("src/a.ts", "// don't ship this.\n");
    const recorded = await scan();
    recorded[join(run.path, "src/a.ts")] = { contraction: 2, wordy: 1 };
    await writeBaselineFile(recorded);

    const code = await runCommentSteCheck(recorded);

    expect(code).toBe(1);
    expect(
      run.errors.some((line) => line.includes("fewer findings than recorded")),
    ).toBe(true);
    expect(run.errors.some((line) => line.includes("--update"))).toBe(true);
  });

  test("a rule the file no longer carries also asks for --update", async () => {
    await run.write("src/a.ts", "// don't ship this.\n");
    const file = join(run.path, "src/a.ts");

    const code = await runCommentSteCheck({
      [file]: { contraction: 1, wordy: 1 },
    });

    expect(code).toBe(1);
    expect(
      run.errors.some((line) => line.includes("fewer findings than recorded")),
    ).toBe(true);
  });

  test("a baseline entry whose file the scan no longer reads fails", async () => {
    await run.write("src/a.ts", "// clean prose.\n");
    const gone = join(run.path, "src/gone.ts");
    await writeBaselineFile({ [gone]: { contraction: 1 } });

    const code = await runCommentSteCheck({ [gone]: { contraction: 1 } });

    expect(code).toBe(1);
    expect(
      run.errors.some((line) => line.includes(gone) && line.includes("stale")),
    ).toBe(true);
  });

  test("a shipped-migration file is not scanned", async () => {
    await run.write(
      "src/db/migrations/2062-01-01_note.ts",
      "// don't ship this.\n",
    );
    await writeBaselineFile({});

    const code = await runCommentSteCheck({});

    expect(code).toBe(0);
    expect(run.errors).toHaveLength(0);
  });
});
