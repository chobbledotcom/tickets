/** The IO shell of the effect check: walk a source tree, build the module
 * graph, and report every module with the pure marker that reaches an effect
 * root. The tests drive this against a fixture tree with fixture
 * declarations; the entry script passes the real ones. */

import { compact } from "#fp";
import type { Alias } from "#scripts/check-imports/rules.ts";
import { readAliases } from "#scripts/check-imports/run.ts";
import {
  type CheckOutput,
  formatFinding,
  reportCheck,
} from "#scripts/check-report.ts";
import { collectFromFiles, collectSourceFiles } from "#scripts/walk-files.ts";
import { carriesPureMarker, PURE_MARKER } from "./effects.ts";
import {
  chainToEffect,
  type ModuleGraph,
  moduleGraph,
  resolveSpecifierToFile,
  type SourceFile,
} from "./graph.ts";

/** What one run checks: the tree, the alias table, and the effect roots. */
export interface EffectsCheck {
  readonly configPath: string;
  readonly effects: Readonly<Record<string, readonly string[]>>;
  readonly output: CheckOutput;
  readonly treeRoot: string;
}

/** The walked file one specifier names, or null when it names nothing
 * under the tree. */
const walkedFileOrNull = (
  specifier: string,
  check: EffectsCheck,
  aliases: Alias[],
  known: ReadonlySet<string>,
): string | null => {
  const file = resolveSpecifierToFile(specifier, check.treeRoot, aliases);
  return file !== null && known.has(file) ? file : null;
};

/** Resolve the root specifiers of every effect, or null with the failure
 * already logged. A root outside the tree would silently hold its effect
 * alone, so it stops the check instead. */
const rootFilesOrNull = (
  check: EffectsCheck,
  walkedFiles: ReadonlySet<string>,
  aliases: Alias[],
): ReadonlyMap<string, readonly string[]> | null => {
  const resolved = Object.entries(check.effects).map(
    ([effect, specifiers]) => ({
      effect,
      entries: specifiers.map((specifier) => ({
        file: walkedFileOrNull(specifier, check, aliases, walkedFiles),
        specifier,
      })),
    }),
  );
  const findings = resolved.flatMap(({ effect, entries }) =>
    entries
      .filter(({ file }) => file === null)
      .map(({ specifier }) =>
        formatFinding(specifier, {
          fix: "Point the effect root at a real module.",
          problem: `carries ${effect} but names no file under ${check.treeRoot}`,
          rule: "effect-roots",
        }),
      ),
  );
  if (findings.length > 0) {
    for (const finding of findings) check.output.logError(finding);
    return null;
  }
  return new Map(
    resolved.map(({ effect, entries }) => [
      effect,
      compact(entries.map(({ file }) => file)),
    ]),
  );
};

/** Every marked module that reaches an effect root, with one chain of
 * imports per effect as evidence. */
const pureFindings = (
  pureFiles: readonly string[],
  graph: ModuleGraph,
  roots: ReadonlyMap<string, readonly string[]>,
): string[] =>
  pureFiles.flatMap((file) => {
    const evidence = [...roots.entries()]
      .map(([effect, files]) => ({
        chain: chainToEffect(graph, new Set(files), file),
        effect,
      }))
      .filter(
        (held): held is { chain: readonly string[]; effect: string } =>
          held.chain !== null,
      )
      .map((held) => `${held.effect}: ${held.chain.join(" → ")}`);
    return evidence.length === 0
      ? []
      : [
          formatFinding(file, {
            fix: `Split the IO shell out, or remove the "${PURE_MARKER}" line.`,
            problem: `reaches an effect root — ${evidence.join("; ")}`,
            rule: "pure-module",
          }),
        ];
  });

/** Run the check. Returns the process exit code. */
export const runEffectsCheck = async (check: EffectsCheck): Promise<number> => {
  const aliases = await readAliases(check.configPath);
  if (aliases === null) {
    check.output.logError(
      `Cannot read the import aliases in ${check.configPath}.`,
    );
    return 1;
  }
  const files: readonly SourceFile[] = await collectFromFiles(
    [check.treeRoot],
    collectSourceFiles,
    (file, content) => [{ content, file }],
  );
  const walkedFiles = new Set(files.map((source) => source.file));
  const graph = moduleGraph(files, aliases, walkedFiles);
  const roots = rootFilesOrNull(check, walkedFiles, aliases);
  if (roots === null) return 1;
  const pureFiles = files
    .filter((source) => carriesPureMarker(source.content))
    .map((source) => source.file);
  return reportCheck({
    ...check.output,
    found: pureFindings(pureFiles, graph, roots),
    guide: '"Pure, functional" in docs/designing-systems.md',
    noun: "pure-module",
    success: `Every one of ${pureFiles.length} pure modules stays pure.`,
  });
};
