/**
 * IO shell for the test-internals check: read the `src/` modules that are
 * pure, scan the test tree, and hold every test file to its recorded count
 * of imports from `src/` internals (see "Keep tests on the public surface"
 * in AGENTS.md). Kept thin so the rules stay testable.
 */

import { carriesPureMarker } from "#scripts/check-effects/effects.ts";
import { readAliases } from "#scripts/check-imports/run.ts";
import { fileCountRatchet } from "#scripts/registry-ratchet/file-counts.ts";
import type { Ratchet } from "#scripts/registry-ratchet/run.ts";
import { collectFromFiles, collectSourceFiles } from "#scripts/walk-files.ts";
import { evidenceMoves } from "./moves.ts";
import { findIssues, type InternalsContext, internalImports } from "./rules.ts";

/** Every source file of the test tree that checks the app. */
const collectTestFiles =
  (context: InternalsContext) =>
  async (root: string): Promise<string[]> =>
    (await collectSourceFiles(root)).filter(
      (file) => !context.skippedTrees.some((tree) => file.startsWith(tree)),
    );

/** Where the check reads its facts: the alias file, the root of the source
 * tree, the seam, and the test trees to leave alone. */
export interface ContextSource {
  blackboxDir: string;
  configPath: string;
  seam: readonly string[];
  skippedTrees: readonly string[];
  sourceRoot: string;
}

/** The context the rules read. A `deno.json` that cannot be read stops the
 * check, since an empty alias table would count nothing. */
export const loadContext = async ({
  blackboxDir,
  configPath,
  seam,
  skippedTrees,
  sourceRoot,
}: ContextSource): Promise<InternalsContext> => {
  const aliases = await readAliases(configPath);
  if (aliases === null) {
    throw new Error(`Cannot read the import aliases in ${configPath}.`);
  }
  const pure = await collectFromFiles(
    [sourceRoot],
    collectSourceFiles,
    (file, content) => (carriesPureMarker(content) ? [file] : []),
  );
  return {
    aliases,
    blackboxDir,
    pure: new Set(pure),
    seam: new Set(seam),
    skippedTrees,
    sourceRoot: `${sourceRoot}/`,
  };
};

/** The test-internals check over `roots`, with the context `source` names.
 * A test file with no counted import holds no entry, so a cleared file drops
 * its entry on the next `--update`. */
export const testInternalsRatchet = async (
  roots: readonly string[],
  source: ContextSource,
): Promise<Ratchet> => {
  const context = await loadContext(source);
  const ratchet = fileCountRatchet({
    collect: collectTestFiles(context),
    countOf: (file, content) => internalImports(file, content, context).length,
    name: "test-internals",
    rule: (file, content, accepted) =>
      findIssues(file, content, accepted, context),
  })(roots);
  return {
    ...ratchet,
    moves: (request) => evidenceMoves(request, context),
  };
};
