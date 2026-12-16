/** Check repository Markdown against the mechanical STE rules. Nothing is
 * accepted outside `scripts/check-ste/records.json`. */

import { join } from "@std/path";
import * as v from "valibot";
import {
  type CheckOutput,
  formatFinding,
  reportCheck,
} from "#scripts/check-report.ts";
import { staleEntryLines } from "#scripts/check-runner.ts";
import { mapFileIo } from "#scripts/fp.ts";
import { readJsonOrThrow } from "#scripts/read-json.ts";
import { collectFiles, directoryEntries } from "#scripts/walk-files.ts";
import { findIssues } from "./rules.ts";

/**
 * Documents that record how something was done or captured at a moment in
 * time — delivered plans, acceptance records, captured evidence. Their words
 * are history, not ours to rewrite now, so no rules apply. The list only
 * shrinks: retire a document and delete its entry.
 */
export interface Records {
  [path: string]: string;
}

/** One Markdown file and its content, ready to check. */
export interface DocumentFile {
  content: string;
  path: string;
}

/** The records list, from the repository root. */
const RECORDS_PATH = "scripts/check-ste/records.json";

/** The trees whose Markdown the check also reads, under the root files. */
const MARKDOWN_ROOTS = ["docs", "scripts", "cli", "e2e-payments"];

/** The Markdown files directly inside `directory`, sorted, joined to it. */
export const markdownFilesIn = async (directory: string): Promise<string[]> =>
  (await directoryEntries(directory))
    .filter((entry) => !entry.isDirectory && entry.name.endsWith(".md"))
    .map((entry) => join(directory, entry.name))
    .toSorted();

/** Whether a walked path is Markdown the check reads: ending in `.md`, not
 * inside a hidden folder or a package folder. */
const isReadableMarkdown = (path: string): boolean =>
  path.endsWith(".md") &&
  path
    .split("/")
    .every((part) => !part.startsWith(".") && part !== "node_modules");

/**
 * The Markdown files anywhere beneath `directory`, sorted. Folders nobody
 * writes — hidden folders and package folders — are left out.
 */
export const markdownFilesUnder = (directory: string): Promise<string[]> =>
  collectFiles(directory, isReadableMarkdown);

/** Every Markdown file the check reads: the root files, plus each named tree. */
export const readDocuments = async (
  root: string,
  trees: readonly string[],
): Promise<DocumentFile[]> => {
  const paths = [
    ...(await markdownFilesIn(root)),
    ...(await mapFileIo(markdownFilesUnder)(trees)).flat(),
  ].toSorted();
  return mapFileIo(async (path: string) => ({
    content: await Deno.readTextFile(path),
    path,
  }))(paths);
};

/** Sorts documents the way a reader meets them: by path. Paths are unique,
 * so the comparison never holds equal. */
const byPath = (left: DocumentFile, right: DocumentFile): number =>
  left.path < right.path ? -1 : 1;

/** Formatted STE findings for one document, in the order they appear. */
const findingsIn = (file: DocumentFile): string[] =>
  findIssues(file.content).map((issue) =>
    formatFinding(`${file.path}:${issue.line}:${issue.column}`, issue),
  );

/**
 * Check `documents` against the mechanical STE rules. A record document is
 * history: no rule applies to it. A records entry whose document no longer
 * exists fails, because the list only shrinks. Findings report in the order a
 * reader reads the documents.
 */
export const runSteCheck = (
  documents: readonly DocumentFile[],
  records: Records,
  output: CheckOutput,
): number => {
  const paths = documents.map((file) => file.path);
  const stale = staleEntryLines(
    paths,
    Object.keys(records),
    RECORDS_PATH,
    "delete the entry",
  );
  const findings = documents
    .filter((file) => records[file.path] === undefined)
    .toSorted(byPath)
    .flatMap(findingsIn);
  return reportCheck({
    ...output,
    found: [...stale, ...findings],
    guide: 'the "Simplified Technical English" section of AGENTS.md',
    noun: "technical-english",
    success:
      "Every policy document passes the simplified-technical-english checks.",
  });
};

/** Check the Markdown documents under `root`, with the records list that
 * `root` holds. */
export const runSteCheckAt = async (
  root: string,
  output: CheckOutput,
): Promise<number> =>
  runSteCheck(
    await readDocuments(
      root,
      MARKDOWN_ROOTS.map((tree) => join(root, tree)),
    ),
    await readJsonOrThrow(
      join(root, RECORDS_PATH),
      v.record(v.string(), v.string()),
    ),
    output,
  );
