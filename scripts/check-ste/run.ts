/** Compare repository prose with its accepted findings. Each allowance can only fall. */

import { join } from "@std/path";
import * as v from "valibot";
import { staleEntryLines } from "#scripts/check-runner.ts";
import { readJsonOrThrow } from "#scripts/read-json.ts";
import {
  type KeyedCheck,
  keyedRatchet,
  type ScannedFile,
} from "#scripts/registry-ratchet/keyed.ts";
import type { Ratchet } from "#scripts/registry-ratchet/run.ts";
import { collectFiles, directoryEntries } from "#scripts/walk-files.ts";
import { findIssues, type SteIssue } from "./rules.ts";

/**
 * Documents that record how something was done or captured at a moment in
 * time — delivered plans, acceptance records, captured evidence. Their words
 * are history, not ours to rewrite now, so no rules and no baseline apply.
 * The list only shrinks: retire a document and delete its entry.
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
    .sort();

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
    ...(await Promise.all(trees.map(markdownFilesUnder))).flat(),
  ].sort();
  const files: DocumentFile[] = [];
  for (const path of paths) {
    files.push({
      content: await Deno.readTextFile(path),
      path,
    });
  }
  return files;
};

/** Source reflow preserves identity. A change to the normalized prose block does not. */
export const identityOf = (issue: SteIssue): string =>
  `${issue.rule} ${issue.problem} in ${issue.context}`;

/** One count per finding identity in each document, placed at the finding's
 * line and column. */
const SPEC: Pick<KeyedCheck<SteIssue>, "keyOf" | "name" | "whereOf"> = {
  keyOf: identityOf,
  name: "ste",
  whereOf: (file, issue) => `${file}:${issue.line}:${issue.column}`,
};

/** Sorts documents the way a reader meets them: by path. Paths are unique,
 * so the comparison never holds equal. */
const byPath = (left: DocumentFile, right: DocumentFile): number =>
  left.path < right.path ? -1 : 1;

/** One document and the findings its prose holds. */
const scanned = (file: DocumentFile): ScannedFile<SteIssue> => ({
  file: file.path,
  findings: findIssues(file.content),
});

/**
 * The Markdown check over `documents`, finding by finding. An identity above
 * its recorded count reports that finding. An entry that now counts fewer
 * asks for the baseline to be lowered. A records entry or a baseline entry
 * whose document no longer exists fails, because both lists only shrink. A
 * record document is history: no rule and no baseline apply to it. Findings
 * report in the order a reader reads the documents.
 */
export const steRatchet = (
  documents: readonly DocumentFile[],
  records: Records,
): Ratchet<"keyed"> => {
  const paths = documents.map((file) => file.path);
  const files = [...documents]
    .filter((file) => records[file.path] === undefined)
    .sort(byPath)
    .map(scanned);
  return keyedRatchet({
    ...SPEC,
    extra: staleEntryLines(
      paths,
      Object.keys(records),
      RECORDS_PATH,
      "delete the entry",
    ),
    files,
    read: paths,
    recorded: files,
  });
};

/** The Markdown check over the documents under `root`, with the records list
 * that `root` holds. */
export const steRatchetAt = async (root: string): Promise<Ratchet<"keyed">> =>
  steRatchet(
    await readDocuments(
      root,
      MARKDOWN_ROOTS.map((tree) => join(root, tree)),
    ),
    await readJsonOrThrow(
      join(root, RECORDS_PATH),
      v.record(v.string(), v.string()),
    ),
  );
