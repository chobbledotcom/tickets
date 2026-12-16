/**
 * IO shell for the copy checks: reads the locale JSON files and reports what
 * the pure rules in `rules.ts` flag. Kept thin so the logic stays testable.
 */

import { sortBy } from "@std/collections/sort-by";
import * as v from "valibot";
import { type CheckOutput, reportCheck } from "#scripts/check-report.ts";
import { parseJson } from "#shared/validation/parse.ts";
import { type CopyEntry, findIssues, formatIssue } from "./rules.ts";

export const CATALOG_DIR = "src/locales/en";

const CatalogFileSchema = v.record(v.string(), v.unknown());

const entriesFromFile = (dir: string, file: string): CopyEntry[] =>
  Object.entries(
    parseJson(CatalogFileSchema, Deno.readTextFileSync(`${dir}/${file}`)),
  ).flatMap(([key, value]) =>
    typeof value === "string" ? [{ file, key, value }] : [],
  );

/** Read every translatable string from a locale folder's JSON files. */
export const readCatalog = (dir: string): CopyEntry[] =>
  sortBy(
    [...Deno.readDirSync(dir)]
      .filter((item) => item.name.endsWith(".json"))
      .flatMap((item) => entriesFromFile(dir, item.name)),
    (entry) => `${entry.file} ${entry.key}`,
  );

/**
 * Check every copy string in a locale folder. Logs a line per issue (or a
 * success line) and returns the process exit code: 0 when clean, 1 otherwise.
 */
export const runCopyCheck = (dir: string, output: CheckOutput): number =>
  reportCheck({
    ...output,
    found: findIssues(readCatalog(dir)).map(formatIssue),
    guide: 'the "Simple Language" section of AGENTS.md',
    noun: "simple-language",
    success: `All user-facing copy in ${dir} passes the simple-language checks.`,
  });
