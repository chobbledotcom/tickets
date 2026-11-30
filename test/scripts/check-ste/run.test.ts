import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import type { CheckOutput } from "#scripts/check-report.ts";
import type { Registry } from "#scripts/check-runner.ts";
import {
  type DocumentFile,
  markdownFilesIn,
  markdownFilesUnder,
  type Records,
  readDocuments,
  steRatchet,
} from "#scripts/check-ste/run.ts";
import { requireValue } from "#shared/required-value.ts";
import { type TempPath, tempDir } from "#test-utils/files.ts";

/** Run the check over `files` against `baseline`, and hand back its exit
 * code. */
const runSteCheck = (
  files: readonly DocumentFile[],
  records: Records,
  baseline: Registry,
  output: CheckOutput,
): Promise<number> => steRatchet(files, records).run(baseline, output);

/** The baseline entry one document holds today. */
const freshEntry = async (content: string): Promise<Record<string, number>> =>
  requireValue(
    (await steRatchet([{ content, path: "x.md" }], {}).fresh())["x.md"],
    "The baseline holds no entry for the document",
  );

describe("reading the markdown the check covers", () => {
  let dir: TempPath;

  const makeDocs = () => {
    Deno.mkdirSync(`${dir.path}/docs`);
    Deno.mkdirSync(`${dir.path}/cli`);
    Deno.mkdirSync(`${dir.path}/scripts/.hidden`, { recursive: true });
    Deno.writeTextFileSync(`${dir.path}/AGENTS.md`, "Write it.\n");
    Deno.writeTextFileSync(`${dir.path}/notes.txt`, "not markdown\n");
    Deno.writeTextFileSync(`${dir.path}/docs/one.md`, "Write one.\n");
    Deno.writeTextFileSync(`${dir.path}/docs/two.md`, "Write two.\n");
    Deno.writeTextFileSync(`${dir.path}/cli/README.md`, "Write three.\n");
    Deno.writeTextFileSync(`${dir.path}/scripts/README.md`, "Write four.\n");
    Deno.writeTextFileSync(
      `${dir.path}/scripts/.hidden/secret.md`,
      "Write five.\n",
    );
  };

  test("markdownFilesIn lists only .md files in one folder, sorted", async () => {
    await withTemp(async () => {
      makeDocs();
      expect(await markdownFilesIn(dir.path)).toEqual([
        `${dir.path}/AGENTS.md`,
      ]);
      expect(await markdownFilesIn(`${dir.path}/docs`)).toEqual([
        `${dir.path}/docs/one.md`,
        `${dir.path}/docs/two.md`,
      ]);
    });
  });

  test("markdownFilesUnder walks a tree, minus hidden folders", async () => {
    await withTemp(async () => {
      makeDocs();
      expect(await markdownFilesUnder(`${dir.path}/scripts`)).toEqual([
        `${dir.path}/scripts/README.md`,
      ]);
    });
  });

  test("readDocuments reads the root files plus every named tree, sorted", async () => {
    await withTemp(async () => {
      makeDocs();
      const documents: DocumentFile[] = await readDocuments(dir.path, [
        `${dir.path}/docs`,
        `${dir.path}/cli`,
        `${dir.path}/scripts`,
      ]);
      expect(documents.map((one) => one.path)).toEqual([
        `${dir.path}/AGENTS.md`,
        `${dir.path}/cli/README.md`,
        `${dir.path}/docs/one.md`,
        `${dir.path}/docs/two.md`,
        `${dir.path}/scripts/README.md`,
      ]);
      expect(documents[0]?.content).toBe("Write it.\n");
    });
  });

  const withTemp = async (run: () => Promise<void>) => {
    dir = tempDir();
    try {
      await run();
    } finally {
      dir.dispose();
    }
  };
});

describe("check-ste runner", () => {
  const output = {
    log: () => {},
    logError: () => {},
  };

  const file = (path: string, content: string): DocumentFile => ({
    content,
    path,
  });

  /** Run the check over one document and one baseline entry, and hand back
   * the exit code plus the lines sent to the error logger. */
  const checkAgainst = async (
    content: string,
    entry: Record<string, number>,
  ): Promise<{ code: number; errors: string[] }> => {
    const errors: string[] = [];
    const code = await runSteCheck(
      [file("a.md", content)],
      {},
      { "a.md": entry },
      {
        log: () => {},
        logError: (line) => errors.push(line),
      },
    );
    return { code, errors };
  };

  test("passes a document at its baseline, finding by finding", async () => {
    const files = [
      file("a.md", "Write it; then stop. It may fail.\n"),
      file("b.md", "Write b; one.\n"),
    ];
    const atBaseline = {
      "a.md": await freshEntry("Write it; then stop. It may fail.\n"),
      "b.md": await freshEntry("Write b; one.\n"),
    };
    expect(await runSteCheck(files, {}, atBaseline, output)).toBe(0);
    // b.md's record now covers none of its findings, so they all rose.
    expect(
      await runSteCheck(files, {}, { ...atBaseline, "b.md": {} }, output),
    ).toBe(1);
  });

  test("fails when one identity rose, naming that finding", async () => {
    const recorded = await freshEntry("Write; one.\n");
    const { code, errors } = await checkAgainst(
      "Write; one. It may fail.\n",
      recorded,
    );
    expect(code).toBe(1);
    // Editing the line makes new prose of every finding on it, so the
    // semicolon's old identity no longer covers it either.
    expect(errors[0]).toBe('a.md:1:6 [semicolon]: ";" — write two sentences');
    expect(errors[1]).toBe(
      'a.md:1:16 [banned-modal]: "may" — use can, will, or must',
    );
    assertStringIncludes(errors[2] ?? "", "2 technical-english issue(s) found");
  });

  test("keeps an allowance from moving to a new line of prose", async () => {
    // The writer removed a grandfathered semicolon and added a different
    // one elsewhere. One finding for one finding, but the new one's prose
    // holds a different identity, so it rose.
    const recorded = await freshEntry("Write; one.\n");
    const { code, errors } = await checkAgainst(
      "It may fail. Also; here.\n",
      recorded,
    );
    expect(code).toBe(1);
    expect(errors[0]).toMatch(/\[banned-modal\]|\[semicolon\]/);
  });

  test("fails when a document improved, so the update lands with its step", async () => {
    const recorded = await freshEntry("Write one; note.\n");
    recorded[Object.keys(recorded)[0]!] = 3;
    const { code, errors } = await checkAgainst("Write one; note.\n", recorded);
    expect(code).toBe(1);
    assertStringIncludes(errors[0] ?? "", "a.md [improved]");
    assertStringIncludes(errors[0] ?? "", "--update");
  });

  test("fails when a document holds no findings any more", async () => {
    const recorded = await freshEntry("Write it; clean.\n");
    const { code, errors } = await checkAgainst("Write it clean.\n", recorded);
    expect(code).toBe(1);
    assertStringIncludes(errors[0] ?? "", "a.md [improved]");
  });

  test("reports findings in path order, whatever order the files arrive in", async () => {
    const files = [
      file("z.md", "Write z; one.\n"),
      file("a.md", "Write a; one.\n"),
    ];
    const errors: string[] = [];
    const code = await runSteCheck(
      files,
      {},
      {},
      {
        ...output,
        logError: (line) => errors.push(line),
      },
    );
    expect(code).toBe(1);
    expect(errors[0]!.startsWith("a.md:")).toBe(true);
    expect(errors[1]!.startsWith("z.md:")).toBe(true);
  });

  test("a document with no entry must be clean", async () => {
    const files = [file("new.md", "Write it; then stop.\n")];
    expect(await runSteCheck(files, {}, {}, output)).toBe(1);
    expect(
      await runSteCheck(
        files,
        {},
        { "new.md": await freshEntry(files[0]!.content) },
        output,
      ),
    ).toBe(0);
  });

  test("skips a record document, however it reads", async () => {
    const files = [file("plan.md", "It's been; simply made, would you not.\n")];
    expect(
      await runSteCheck(files, { "plan.md": "a record" }, {}, output),
    ).toBe(0);
    expect(await steRatchet(files, { "plan.md": "a record" }).fresh()).toEqual(
      {},
    );
  });

  test("the recorded baseline holds every non-record document's findings", async () => {
    const documents = [
      file("a.md", "Write; one.\n"),
      file("plan.md", "It's been; simply made.\n"),
    ];
    expect(
      await steRatchet(documents, { "plan.md": "a record" }).fresh(),
    ).toEqual({
      "a.md": await freshEntry("Write; one.\n"),
    });
  });

  test("fails for a records or baseline entry that names no document", async () => {
    const files = [file("a.md", "Write it.\n")];
    const errors: string[] = [];
    const code = await runSteCheck(
      files,
      { "gone.md": "a record" },
      { "also-gone.md": {} },
      {
        ...output,
        logError: (line) => errors.push(line),
      },
    );
    expect(code).toBe(1);
    assertStringIncludes(errors[0] ?? "", "gone.md");
    assertStringIncludes(errors[0] ?? "", "records.json");
    assertStringIncludes(errors[1] ?? "", "also-gone.md");
    assertStringIncludes(errors[1] ?? "", "baseline.json");
  });

  test("logs the success line when everything matches", async () => {
    const lines: string[] = [];
    const code = await runSteCheck(
      [file("a.md", "Write it.\n")],
      {},
      {},
      { ...output, log: (line) => lines.push(line) },
    );
    expect(code).toBe(0);
    expect(lines).toEqual([
      "Every policy document passes the simplified-technical-english checks.",
    ]);
  });
});

describe("the baseline the update step records", () => {
  test("an entry counts each finding identity", async () => {
    const entry = await freshEntry("Write; one. It may fail.\n");
    expect(Object.keys(entry)).toEqual([
      'semicolon ";" in Write; one. It may fail.',
      'banned-modal "may" in Write; one. It may fail.',
    ]);
    expect(Object.values(entry)).toEqual([1, 1]);
    expect(await freshEntry("Write it clean.\n")).toEqual({});
  });

  test("a repeated finding on one prose line counts together", async () => {
    const entry = await freshEntry("Write one; also two;\n");
    expect(entry).toEqual({
      'semicolon ";" in Write one; also two;': 2,
    });
  });
});
