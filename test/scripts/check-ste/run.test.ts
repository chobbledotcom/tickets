import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  type DocumentFile,
  markdownFilesIn,
  markdownFilesUnder,
  readDocuments,
  runSteCheck,
  runSteCheckAt,
} from "#scripts/check-ste/run.ts";
import { checkScriptRun } from "#test-utils/check-script.ts";

describe("reading the markdown the check covers", () => {
  const run = checkScriptRun();

  const makeDocs = async () => {
    await run.write("AGENTS.md", "Write it.\n");
    await run.write("notes.txt", "not markdown\n");
    await run.write("docs/one.md", "Write one.\n");
    await run.write("docs/two.md", "Write two.\n");
    await run.write("cli/README.md", "Write three.\n");
    await run.write("e2e-payments/notes.txt", "");
    await run.write("scripts/README.md", "Write four.\n");
    await run.write("scripts/.hidden/secret.md", "Write five.\n");
    await run.write("scripts/check-ste/records.json", "{}");
  };

  test("markdownFilesIn lists only .md files in one folder, sorted", async () => {
    await makeDocs();
    expect(await markdownFilesIn(run.path)).toEqual([`${run.path}/AGENTS.md`]);
    expect(await markdownFilesIn(`${run.path}/docs`)).toEqual([
      `${run.path}/docs/one.md`,
      `${run.path}/docs/two.md`,
    ]);
  });

  test("markdownFilesUnder walks a tree, minus hidden folders", async () => {
    await makeDocs();
    expect(await markdownFilesUnder(`${run.path}/scripts`)).toEqual([
      `${run.path}/scripts/README.md`,
    ]);
  });

  test("readDocuments reads the root files plus every named tree, sorted", async () => {
    await makeDocs();
    const documents: DocumentFile[] = await readDocuments(run.path, [
      `${run.path}/docs`,
      `${run.path}/cli`,
      `${run.path}/scripts`,
    ]);
    expect(documents.map((one) => one.path)).toEqual([
      `${run.path}/AGENTS.md`,
      `${run.path}/cli/README.md`,
      `${run.path}/docs/one.md`,
      `${run.path}/docs/two.md`,
      `${run.path}/scripts/README.md`,
    ]);
    expect(documents[0]?.content).toBe("Write it.\n");
  });

  test("runSteCheckAt checks every Markdown tree against records.json", async () => {
    await makeDocs();
    expect(await runSteCheckAt(run.path, run.output)).toBe(0);
    expect(run.logs).toEqual([
      "Every policy document passes the simplified-technical-english checks.",
    ]);

    await run.write("docs/two.md", "Write it; then stop.\n");
    expect(await runSteCheckAt(run.path, run.output)).toBe(1);
    assertStringIncludes(run.errors[0] ?? "", "[semicolon]");
  });
});

describe("check-ste runner", () => {
  const run = checkScriptRun();

  const file = (path: string, content: string): DocumentFile => ({
    content,
    path,
  });

  test("reports every finding with path, line, column, rule, and fix", () => {
    const code = runSteCheck(
      [file("a.md", "Write; one. It may fail.\n")],
      {},
      run.output,
    );
    expect(code).toBe(1);
    expect(run.errors[0]).toBe(
      'a.md:1:6 [semicolon]: ";" — write two sentences',
    );
    expect(run.errors[1]).toBe(
      'a.md:1:16 [banned-modal]: "may" — use can, will, or must',
    );
    assertStringIncludes(
      run.errors[2] ?? "",
      "2 technical-english issue(s) found",
    );
  });

  test("reports findings in path order, whatever order the files arrive in", () => {
    const files = [
      file("z.md", "Write z; one.\n"),
      file("a.md", "Write a; one.\n"),
      file("m.md", "Write m; one.\n"),
    ];
    expect(runSteCheck(files, {}, run.output)).toBe(1);
    expect(run.errors[0]!.startsWith("a.md:")).toBe(true);
    expect(run.errors[1]!.startsWith("m.md:")).toBe(true);
    expect(run.errors[2]!.startsWith("z.md:")).toBe(true);
  });

  test("skips a record document, however it reads", () => {
    const files = [file("plan.md", "It's been; simply made, would you not.\n")];
    expect(runSteCheck(files, { "plan.md": "a record" }, run.output)).toBe(0);
  });

  test("fails for a records entry that names no document", () => {
    const files = [file("a.md", "Write it.\n")];
    expect(runSteCheck(files, { "gone.md": "a record" }, run.output)).toBe(1);
    assertStringIncludes(run.errors[0] ?? "", "gone.md");
    assertStringIncludes(run.errors[0] ?? "", "records.json");
  });

  test("logs the success line when every document is clean", () => {
    expect(runSteCheck([file("a.md", "Write it.\n")], {}, run.output)).toBe(0);
    expect(run.logs).toEqual([
      "Every policy document passes the simplified-technical-english checks.",
    ]);
  });
});
