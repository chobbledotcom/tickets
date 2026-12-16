// effects: pure
/**
 * The counts of the single-assignment check: one count of unmarked sites for
 * each source tree, held against the record. A tree above its record fails,
 * and a tree below it asks for the record to fall. A file that is new since
 * the merge base must hold no site, so new code starts clean.
 */

import { sortStrings, sum } from "#fp";
import { formatFinding } from "#scripts/check-report.ts";
import {
  type Counts,
  fileFindingLines,
  type PerFileFinding,
} from "#scripts/check-runner.ts";
import { ownValue } from "#scripts/fp.ts";
import type { MarkerProblem } from "#scripts/ignore-markers.ts";
import {
  REGISTRIES,
  updateCommand,
} from "#scripts/registry-ratchet/registries.ts";
import { MUTATIONS, type Site } from "./rules.ts";

const NAME = "single-assignment";

/** One file's unmarked sites and its marker problems. */
export interface FileScan {
  file: string;
  markerProblems: readonly MarkerProblem[];
  sites: readonly Site[];
}

/** One source tree and the files the check read in it. */
export interface TreeScan {
  files: readonly FileScan[];
  tree: string;
}

/** What one comparison reads: the scans, the record, and the files that the
 * branch changed and added since the merge base. */
export interface TreeComparison {
  accepted: Counts;
  added: ReadonlySet<string>;
  changed: ReadonlySet<string>;
  scans: readonly TreeScan[];
}

/** The count of unmarked sites in each tree. */
export const treeCounts = (scans: readonly TreeScan[]): Counts =>
  Object.fromEntries(
    scans.map(({ files, tree }) => [
      tree,
      sum(files.map(({ sites }) => sites.length)),
    ]),
  );

/** The record must not name a tree that the check does not read. A tree that
 * the record leaves out holds a record of zero, as in every registry. */
const assertKnownTrees = (
  accepted: Counts,
  scans: readonly TreeScan[],
): void => {
  const read = scans.map(({ tree }) => tree);
  const extra = Object.keys(accepted).filter((tree) => !read.includes(tree));
  if (extra.length === 0) return;
  throw new Error(
    `${REGISTRIES[NAME].file} names a tree that the check does not read: ` +
      `${extra.join(", ")}. The trees are ${read.join(", ")}.`,
  );
};

/** The finding of one site. A new file words the problem for a new file. */
const siteFinding = (
  { kind, line }: Site,
  suffix: string,
  rule: string,
): PerFileFinding => ({
  fix: MUTATIONS[kind].fix,
  line,
  problem: `${MUTATIONS[kind].problem}${suffix}`,
  rule,
});

/** The sites of every file in `files` that the branch changed. */
const changedSiteFindings = (
  files: readonly FileScan[],
  comparison: TreeComparison,
): string[] =>
  files
    .filter(
      ({ file }) => comparison.changed.has(file) && !comparison.added.has(file),
    )
    .flatMap(({ file, sites }) =>
      fileFindingLines(
        file,
        sites.map((site) => siteFinding(site, "", site.kind)),
      ),
    );

/** The finding of one tree against its record, with the sites to fix when the
 * tree rose. */
const treeFinding = (
  { files, tree }: TreeScan,
  comparison: TreeComparison,
): string[] => {
  const count = sum(files.map(({ sites }) => sites.length));
  const recorded = ownValue(comparison.accepted, tree) ?? 0;
  if (count < recorded) {
    return [
      formatFinding(tree, {
        fix: `run \`${updateCommand(NAME)}\` to record the count`,
        problem: `holds ${count} unmarked site(s), fewer than the ${recorded} recorded`,
        rule: "improved",
      }),
    ];
  }
  if (count === recorded) return [];
  return [
    formatFinding(tree, {
      fix: "convert the sites that the branch added, or mark a site that must stay",
      problem: `holds ${count} unmarked site(s), more than the ${recorded} recorded`,
      rule: "raised",
    }),
    ...changedSiteFindings(files, comparison),
  ];
};

/** One finding per site of each new file, and one per wrong marker. */
const fileFindings = (
  { added }: TreeComparison,
  { file, markerProblems, sites }: FileScan,
): string[] =>
  fileFindingLines(file, [
    ...(added.has(file)
      ? sites.map((site) => siteFinding(site, " in a new file", "new-file"))
      : []),
    ...markerProblems,
  ]);

/** Every finding of one comparison, sorted. A record that misses a tree or
 * holds another tree throws. */
export const treeFindings = (comparison: TreeComparison): string[] => {
  assertKnownTrees(comparison.accepted, comparison.scans);
  return sortStrings([
    ...comparison.scans.flatMap((scan) => treeFinding(scan, comparison)),
    ...comparison.scans.flatMap(({ files }) =>
      files.flatMap((file) => fileFindings(comparison, file)),
    ),
  ]);
};
