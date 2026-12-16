/**
 * Check that every known-equivalent mutant entry still points at a real mutant.
 *
 *
 * Resolution only: no lint, no type-check, no tests, so it is fast enough to
 * run on every commit. Re-proving that an entry is still *equivalent* applies
 * each mutant through the static gates and stays `mutation:audit-equivalents`.
 *
 * An entry fails here when it is a duplicate, when its path is not the
 * canonical project-relative one the mutation runner keys by, or when nothing
 * it could suppress exists any more.
 */

import { relative, resolve } from "@std/path";
import { mapSequential, partition, requiredMapValue } from "#fp";
import { shortHash } from "#scripts/checksum.ts";
import { seenBefore } from "#shared/seen-before.ts";
import {
  readSourceMutantsByPath,
  whyPathUnusable,
} from "./equivalent-registry.ts";
import {
  listRegistryFiles,
  parseRegistryText,
  registryFilePath,
} from "./ignore.ts";

interface EquivalentCheckOptions {
  /** Where the registry files live. */
  registryDir: string | URL;
  /** The project root every entry's path is written relative to. */
  root: string;
}

interface Entry {
  key: string;
  registry: string;
  sourcePath: string;
}

const readEntries = async (
  registryDir: string | URL,
  root: string,
): Promise<Entry[]> => {
  const files = await listRegistryFiles(registryDir);
  const perFile = await mapSequential(async (file: string | URL) => {
    const registry = relative(root, registryFilePath(file));
    return parseRegistryText(await Deno.readTextFile(file), file).map(
      (parsed) => ({
        key: parsed.key,
        registry,
        sourcePath: parsed.sourcePath,
      }),
    );
  })(files);
  return perFile.flat();
};

/**
 * The stamp a new or re-derived entry carries for a source file as the file
 * stands now: the person re-derives the proof against the current text, then
 * writes the line with this token.
 */
export const stampForSource = async (
  root: string,
  sourcePath: string,
): Promise<string> => {
  const file = resolve(root, sourcePath);
  return `audited:${shortHash(await Deno.readTextFile(file))}`;
};

export const checkEquivalentMutants = async (
  options: EquivalentCheckOptions,
): Promise<string[]> => {
  const { root } = options;
  const entries = await readEntries(options.registryDir, root);
  const [usableClassified, unusableClassified] = partition(
    ({ why }: { entry: Entry; why: string | null }) => why === null,
  )(
    entries.map((entry) => ({
      entry,
      why: whyPathUnusable(entry.sourcePath, root),
    })),
  );
  const pathProblems = unusableClassified.map(
    ({ entry, why }) => `${why} (${entry.registry}): ${entry.key}`,
  );
  const usable = usableClassified.map(({ entry }) => entry);
  const byPath = await readSourceMutantsByPath(
    root,
    usable.map((entry) => entry.sourcePath),
  );
  const isDuplicate = seenBefore();
  const entryProblems = usable.flatMap((entry) => {
    const source = requiredMapValue(byPath, entry.sourcePath);
    return [
      ...(isDuplicate(entry.key)
        ? [`duplicate (${entry.registry}): ${entry.key}`]
        : []),
      ...(source === null || !source.mutants.has(entry.key)
        ? [
            `stale (delete the entry: no exact mutant matches) (${entry.registry}): ${entry.key}`,
          ]
        : []),
    ];
  });
  return [...pathProblems, ...entryProblems];
};
