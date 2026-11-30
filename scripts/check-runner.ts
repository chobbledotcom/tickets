/**
 * Building block for a whole-tree check built from one per-file rule: scan
 * the trees, hand each file to the rule, and report what it found through the
 * house shape. The rule returns each finding with its line and the words
 * `formatFinding` prints.
 */

import * as v from "valibot";
import { notCoveredBy } from "#fp";
import { integerAtLeast } from "#shared/validation/number.ts";
import {
  type CheckOutput,
  formatFinding,
  reportCheck,
} from "./check-report.ts";
import {
  REGISTRIES,
  type RegistryName,
  updateCommand,
} from "./registry-ratchet/registries.ts";
import { collectFromFiles } from "./walk-files.ts";

/** A registry of `{ path: count }`. */
export type Counts = Record<string, number>;

/** One whole-tree counts check's run: the roots it reads, the recorded
 * counts, and where the report goes. The one signature every
 * flat-counts-ratchet check exposes. */
export type CountsCheck = (
  roots: readonly string[],
  accepted: Counts,
  output: CheckOutput,
) => Promise<number>;

/** One count per path of the findings a whole-tree rule reports, so a file the
 * fix cleared drops its registry entry. */
export const countsByPath = (findings: readonly { path: string }[]): Counts => {
  const counts: Counts = {};
  for (const finding of findings) {
    counts[finding.path] = (counts[finding.path] ?? 0) + 1;
  }
  return counts;
};

/** Whether any count in `fresh` rose above the number `recorded` holds for
 * the same key — a count that was never recorded starts at zero, so a new
 * entry above zero is a rise too. */
export const countsRose = (recorded: Counts, fresh: Counts): boolean =>
  Object.entries(fresh).some(([key, count]) => count > (recorded[key] ?? 0));

/** What a per-file count check says about one file, in the words of its rule. */
export interface RecordWords {
  /** The problem when the file holds nothing and an entry remains. */
  clean: string;
  /** The problem when the count fell below its record. */
  fewer: (count: number, recorded: number) => string;
  /** The check, whose registry and update command the fixes name. */
  name: RegistryName;
}

/**
 * One file's findings against its recorded count. The items past the count
 * fail. A fallen count asks for its record. An entry for a file with no item
 * asks for its deletion. One rule behind every per-file counts check, so the
 * checks cannot drift apart.
 */
export const findingsPastRecord = <Item>(
  file: string,
  items: readonly Item[],
  accepted: Counts,
  words: RecordWords,
  past: (item: Item) => PerFileFinding,
): PerFileFinding[] => {
  const recorded = accepted[file] ?? 0;
  if (items.length === 0) {
    return file in accepted
      ? [
          {
            fix: `delete the entry in ${REGISTRIES[words.name].file}`,
            line: 1,
            problem: words.clean,
            rule: "stale-entry",
          },
        ]
      : [];
  }
  if (items.length < recorded) {
    return [
      {
        fix: `run \`${updateCommand(words.name)}\` to record the count`,
        line: 1,
        problem: words.fewer(items.length, recorded),
        rule: "improved",
      },
    ];
  }
  return items.slice(recorded).map(past);
};

/** The counts one rule holds in one file: a whole count per rule, never
 * negative. */
export const COUNTS_SCHEMA = v.record(v.string(), integerAtLeast(0));

/** One per-file ratchet's records: one entry per path, one count per rule
 * or finding identity. */
export type Registry = Record<string, Counts>;

/** One finding a per-file rule reports. The path is added while scanning. */
export interface PerFileFinding {
  /** How to put it right. */
  fix: string;
  /** The line the finding sits on, 1-based. */
  line: number;
  /** What was found. */
  problem: string;
  rule: string;
}

/** A check's own words for its report: where the rule is written down, what
 * one finding is called, and what to say when nothing was found. */
export interface CheckWords {
  guide: string;
  noun: string;
  success: string;
}

/** Every finding of one file, written in the house format. */
export const fileFindingLines = (
  file: string,
  findings: readonly PerFileFinding[],
): string[] =>
  findings.map((issue) => formatFinding(`${file}:${issue.line}`, issue));

/**
 * Every registry entry whose key names nothing the check now reads. The
 * lists only shrink, so a stale entry reports itself.
 */
export const staleEntryLines = (
  read: readonly string[],
  keys: readonly string[],
  registry: string,
  fix: string,
): string[] =>
  notCoveredBy(
    (path: string) => path,
    read,
  )(keys)
    .sort()
    .map((path) =>
      formatFinding(path, {
        fix,
        problem: `entry names nothing the check reads (${registry})`,
        rule: "stale-entry",
      }),
    );

/** One collector a whole-tree check reads its files through. */
export type Collector = (root: string) => Promise<string[]>;

/** One per-file rule a registry-free whole-tree check runs. */
type FileRule = (file: string, content: string) => PerFileFinding[];

/** One per-file rule that also reads the check's counts registry. */
export type CountedFileRule = (
  file: string,
  content: string,
  accepted: Counts,
) => PerFileFinding[];

/** Report one whole-tree check's findings in the house shape. */
export const reportFound = (
  output: CheckOutput,
  found: string[],
  words: CheckWords,
): number =>
  reportCheck({
    ...output,
    found,
    ...words,
  });

/** Build a whole-tree check from one per-file rule over one collector. */
export const perFileCheck =
  (
    collect: Collector,
    rule: FileRule,
    words: CheckWords,
  ): ((roots: readonly string[], output: CheckOutput) => Promise<number>) =>
  async (roots, output) =>
    reportFound(
      output,
      await collectFromFiles(roots, collect, (file, content) =>
        fileFindingLines(file, rule(file, content)),
      ),
      words,
    );

/**
 * Build a whole-tree check whose per-file rule reads a counts registry: the
 * rule sees the recorded counts, and every registry entry whose key names
 * nothing the check now reads reports itself, since a registry only falls.
 * One mechanism behind every counts-ratchet check, so the IO shells cannot
 * drift apart.
 */
export const registryCheck =
  (
    collect: Collector,
    rule: CountedFileRule,
    name: RegistryName,
  ): CountsCheck =>
  async (roots, accepted, output) => {
    const paths: string[] = [];
    const found = await collectFromFiles(roots, collect, (file, content) => {
      paths.push(file);
      return fileFindingLines(file, rule(file, content, accepted));
    });
    const stale = staleEntryLines(
      paths,
      Object.keys(accepted),
      REGISTRIES[name].file,
      "delete the entry",
    );
    return reportFound(output, [...found, ...stale].sort(), REGISTRIES[name]);
  };
