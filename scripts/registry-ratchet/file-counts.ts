/**
 * The flat registry check that holds one count per file: the per-file rule
 * reads the recorded counts, and `--update` records what each file counts
 * now. One declaration per check.
 */

import {
  type Collector,
  type CountedFileRule,
  type Counts,
  registryCheck,
} from "#scripts/check-runner.ts";
import { collectFromFiles } from "#scripts/walk-files.ts";
import { bindFirst } from "#shared/fp-bind.ts";
import type { RegistryName } from "./registries.ts";
import { countsRatchet, type Ratchet } from "./run.ts";

/** One check that holds one count per file. */
export interface FileCountCheck {
  collect: Collector;
  /** What one file counts now. A file that counts zero holds no entry. */
  countOf: (file: string, content: string) => number;
  name: RegistryName;
  rule: CountedFileRule;
}

/** One count per file that `countOf` counts above zero in. */
const fileCounts = async (
  roots: readonly string[],
  collect: Collector,
  countOf: (file: string, content: string) => number,
): Promise<Counts> =>
  Object.fromEntries(
    await collectFromFiles(roots, collect, (file, content) => {
      const count = countOf(file, content);
      return count > 0 ? [[file, count] as const] : [];
    }),
  );

/** The check `check` declares, over `roots`. */
const fileCountRatchetOver = (
  check: FileCountCheck,
  roots: readonly string[],
): Ratchet<"flat"> =>
  countsRatchet(
    check.name,
    roots,
    (trees) => fileCounts(trees, check.collect, check.countOf),
    registryCheck(check.collect, check.rule, check.name),
  );

/** The check that one declaration names, over the roots it is given. */
export const fileCountRatchet = bindFirst(fileCountRatchetOver);
