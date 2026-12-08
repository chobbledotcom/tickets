import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { join } from "@std/path";
import { describe, it } from "@std/testing/bdd";
import { runCommentSteCheck } from "#scripts/check-comments/ste-run.ts";
import { checkScriptRun } from "#test-utils/check-script.ts";

describe("comment language check shell", () => {
  const run = checkScriptRun();

  it("reports findings in source files and published documentation barrels", async () => {
    await run.write("src/a.ts", "// don't ship this.\n");
    await run.write("src/doc.ts", "// simply wait.\n");
    await run.write("src/docs/notes.ts", "// Ship it; now.\n");

    const code = await runCommentSteCheck([run.path], run.output);

    expect(code).toBe(1);
    expect(
      run.errors.some((line) =>
        line.includes(`${join(run.path, "src/a.ts")}:1 [contraction]: "don't"`),
      ),
    ).toBe(true);
    expect(
      run.errors.some((line) =>
        line.includes(`${join(run.path, "src/doc.ts")}:1 [wordy]: "simply"`),
      ),
    ).toBe(true);
    expect(
      run.errors.some((line) =>
        line.includes(`${join(run.path, "src/docs/notes.ts")}:1 [semicolon]`),
      ),
    ).toBe(true);
    expect(run.errors.some((line) => line.includes("3 comment-language"))).toBe(
      true,
    );
  });

  it("passes clean prose and ignores shipped migrations and JavaScript", async () => {
    await run.write("src/a.ts", "// Clean prose.\n");
    await run.write(
      "src/db/migrations/2062-01-01_note.ts",
      "// don't ship this.\n",
    );
    await run.write("src/ui/static/bundle.js", "// simply wait.\n");
    await run.write("src/ui/client/legacy.js", "// simply wait.\n");

    const code = await runCommentSteCheck([run.path], run.output);

    expect(code).toBe(0);
    expect(run.errors).toHaveLength(0);
    assertStringIncludes(
      run.logs[0] ?? "",
      "Every comment in src passes the comment-language checks.",
    );
  });
});
