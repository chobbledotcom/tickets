/** The import graph behind the effect table, as pure functions: build the
 * graph from source texts, then show one chain of imports from a file to
 * an effect root as evidence. */

import { join, normalize } from "@std/path";
import { iterateUntil, mapNotNullish, uniqueBy } from "#fp";
import {
  type Alias,
  resolveSpecifier,
  topLevelImports,
} from "#scripts/check-imports/rules.ts";
import { lineAt } from "#scripts/line-column.ts";
import { parseProgram } from "#scripts/parse-program.ts";
import { nodesOf, type ProgramNode } from "#scripts/walk-nodes.ts";

/** One source file and its text, as the graph builder reads it. */
export interface SourceFile {
  readonly content: string;
  readonly file: string;
}

/** Each walked file, and the local files its runtime imports (static and
 * dynamic) load. */
export type ModuleGraph = ReadonlyMap<string, readonly string[]>;

/** The local file one import specifier loads, or null when it names an
 * external package or an alias the table does not hold. */
export const resolveSpecifierToFile = (
  specifier: string,
  fromFile: string,
  aliases: Alias[],
): string | null => {
  if (specifier.startsWith("#")) {
    const target = resolveSpecifier(aliases, specifier);
    return target === null ? null : normalize(target).replace(/^\.\//, "");
  }
  if (specifier.startsWith(".")) {
    return normalize(join(fromFile, "..", specifier));
  }
  return null;
};

/** One literal dynamic import and the line it sits on. */
export interface DynamicImport {
  readonly line: number;
  readonly specifier: string;
}

const dynamicImportOf = (
  content: string,
  node: ProgramNode,
): DynamicImport | null => {
  const source = node.source;
  return node.type === "ImportExpression" &&
    typeof source === "object" &&
    source !== null &&
    "value" in source &&
    typeof source.value === "string" &&
    typeof node.start === "number"
    ? {
        line: lineAt(content, node.start),
        specifier: source.value,
      }
    : null;
};

/** Every literal dynamic import in one parsed module. A dynamic import with a
 * computed specifier loads nothing this graph can name. */
export const dynamicImports = (
  file: string,
  content: string,
): readonly DynamicImport[] =>
  mapNotNullish((node: ProgramNode) => dynamicImportOf(content, node))(
    nodesOf(parseProgram(file, content)),
  );

/** One local file loaded at run time, with the 1-based line of its import. */
export interface LocalImport {
  line: number;
  target: string;
}

/** Every local file a module's runtime static imports, re-exports, and
 * literal dynamic imports load, with each import's 1-based line. */
export const runtimeLocalImports = (
  file: string,
  content: string,
  aliases: Alias[],
): LocalImport[] => {
  const loads = [
    ...topLevelImports(file, content).filter((line) => !line.typeOnly),
    ...dynamicImports(file, content),
  ];
  return mapNotNullish(
    ({ line, specifier }: { line: number; specifier: string }) => {
      const target = resolveSpecifierToFile(specifier, file, aliases);
      return target === null ? null : { line, target };
    },
  )(loads);
};

/** The local files one module's runtime imports load. A type-only
 * import or re-export loads nothing; a runtime re-export loads its
 * source like an import. A resolved path outside the walked set holds
 * no effect data and stays out. */
const importsOf = (
  file: string,
  content: string,
  aliases: Alias[],
  walkedFiles: ReadonlySet<string>,
): readonly string[] =>
  runtimeLocalImports(file, content, aliases)
    .map(({ target }) => target)
    .filter((target) => walkedFiles.has(target));

/** Build the graph over the walked files. */
export const moduleGraph = (
  files: readonly SourceFile[],
  aliases: Alias[],
  walkedFiles: ReadonlySet<string>,
): ModuleGraph =>
  new Map(
    files.map(({ content, file }) => [
      file,
      importsOf(file, content, aliases, walkedFiles),
    ]),
  );

interface BfsEntry {
  readonly current: string;
  readonly path: readonly string[];
}

interface BfsState {
  readonly frontier: readonly BfsEntry[];
  readonly visited: ReadonlySet<string>;
}

/** One chain of imports from `file` to a root that carries the effect,
 * or null when the file carries no such root. The chain names the file
 * itself and every import hop to the root. */
export const chainToEffect = (
  graph: ModuleGraph,
  rootFiles: ReadonlySet<string>,
  file: string,
): readonly string[] | null =>
  iterateUntil<BfsState, readonly string[] | null>(
    {
      frontier: [{ current: file, path: [file] }],
      visited: new Set([file]),
    },
    ({ frontier, visited }) => {
      const hit = frontier.find(({ current }) => rootFiles.has(current));
      if (hit !== undefined) return { done: true, value: hit.path };
      const nextFrontier = uniqueBy((entry: BfsEntry) => entry.current)(
        frontier.flatMap(({ current, path }) =>
          (graph.get(current) ?? [])
            .filter((next) => !visited.has(next))
            .map(
              (next): BfsEntry => ({ current: next, path: [...path, next] }),
            ),
        ),
      );
      if (nextFrontier.length === 0) return { done: true, value: null };
      return {
        done: false,
        next: {
          frontier: nextFrontier,
          visited: new Set([
            ...visited,
            ...nextFrontier.map(({ current }) => current),
          ]),
        },
      };
    },
  );
