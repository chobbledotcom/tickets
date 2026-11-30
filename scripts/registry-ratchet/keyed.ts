/**
 * The registry check whose entries hold one count per key inside each file:
 * a rule for the comment check, a rule-plus-prose identity for the Markdown
 * check. One shape behind both, so the shells cannot drift apart.
 */

import { type CheckOutput, formatFinding } from "#scripts/check-report.ts";
import {
  type Counts,
  countsRose,
  type PerFileFinding,
  type Registry,
  reportFound,
  staleEntryLines,
} from "#scripts/check-runner.ts";
import { countBy } from "#scripts/count-by.ts";
import { REGISTRIES, type RegistryName, updateCommand } from "./registries.ts";
import type { Ratchet } from "./run.ts";

/** One scanned file and the findings it holds. */
export interface ScannedFile<F> {
  file: string;
  findings: readonly F[];
}

/**
 * One keyed registry check: how it counts and places its findings, and what
 * it read. The key decides what one count stands for. `files` are the files
 * it compares, `read` is every file it read, `recorded` names the files that
 * `--update` gives an entry, and `extra` holds the findings its other lists
 * add.
 */
export interface KeyedCheck<F extends PerFileFinding> {
  extra: readonly string[];
  files: readonly ScannedFile<F>[];
  keyOf: (finding: F) => string;
  name: RegistryName;
  read: readonly string[];
  recorded: readonly ScannedFile<F>[];
  whereOf: (file: string, finding: F) => string;
}

/** The first `excess` findings of each key, in source order. */
const firstPast = <F>(
  findings: readonly F[],
  keyOf: (finding: F) => string,
  excess: ReadonlyMap<string, number>,
): F[] => {
  const shown = new Map<string, number>();
  return findings.filter((finding) => {
    const key = keyOf(finding);
    const count = (shown.get(key) ?? 0) + 1;
    shown.set(key, count);
    return count <= (excess.get(key) ?? 0);
  });
};

/** How many findings of each key the recorded counts do not allow. */
const excessOver = (current: Counts, recorded: Counts): Map<string, number> =>
  new Map(
    Object.entries(current)
      .map(([key, count]) => [key, count - (recorded[key] ?? 0)] as const)
      .filter(([, past]) => past > 0),
  );

/** One file's findings against its recorded counts: only the findings that
 * sit past their recorded count, in source order, or the one prompt that
 * asks for a fallen count to be recorded. */
const compareCounts = <F extends PerFileFinding>(
  check: KeyedCheck<F>,
  scanned: ScannedFile<F>,
  recorded: Counts,
): string[] => {
  const current = countBy(check.keyOf)(scanned.findings);
  if (countsRose(recorded, current)) {
    const past = firstPast(
      scanned.findings,
      check.keyOf,
      excessOver(current, recorded),
    );
    return past.map((finding) =>
      formatFinding(check.whereOf(scanned.file, finding), finding),
    );
  }
  const fell = Object.entries(recorded).some(
    ([key, count]) => count > (current[key] ?? 0),
  );
  if (!fell) return [];
  const parts = Object.entries(current).map(
    ([key, count]) => `${key}: ${count}`,
  );
  const summary = parts.length === 0 ? "none" : parts.join(", ");
  return [
    formatFinding(scanned.file, {
      fix: `run \`${updateCommand(check.name)}\` to record the step`,
      problem: `fewer findings than recorded (${summary})`,
      rule: "improved",
    }),
  ];
};

/**
 * Compare every scanned file against the registry. A key above its recorded
 * count reports its findings. A file that now counts fewer asks for the
 * registry to record the step, so an improvement lands together with its
 * ratchet step. A registry entry whose file the check no longer reads fails,
 * because the list only shrinks. Returns the process exit code.
 */
const keyedRegistryCheck = <F extends PerFileFinding>(
  check: KeyedCheck<F>,
  registry: Registry,
  output: CheckOutput,
): number =>
  reportFound(
    output,
    [
      ...check.files.flatMap((file) =>
        compareCounts(check, file, registry[file.file] ?? {}),
      ),
      ...check.extra,
      ...staleEntryLines(
        check.read,
        Object.keys(registry),
        REGISTRIES[check.name].file,
        "delete the entry",
      ),
    ],
    REGISTRIES[check.name],
  );

/** The registry that the recorded files hold today: one entry per file, one
 * count per key. */
const keyedRegistry = <F extends PerFileFinding>(
  check: KeyedCheck<F>,
): Registry =>
  Object.fromEntries(
    check.recorded.map(({ file, findings }) => [
      file,
      countBy(check.keyOf)(findings),
    ]),
  );

/** The ratchet of one keyed registry check. */
export const keyedRatchet = <F extends PerFileFinding>(
  check: KeyedCheck<F>,
): Ratchet<"keyed"> => ({
  fresh: () => Promise.resolve(keyedRegistry(check)),
  name: check.name,
  run: (registry, output) =>
    Promise.resolve(keyedRegistryCheck(check, registry, output)),
  shape: "keyed",
});
