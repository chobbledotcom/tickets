import { mapNotNullish } from "#fp";
import { byLine } from "#scripts/check-report.ts";
import { lineAt } from "#scripts/line-column.ts";
import { type ParsedStatement, parseProgram } from "#scripts/parse-program.ts";
import { blankSpans } from "#scripts/typescript-lex.ts";

export interface Alias {
  name: string;
  target: string;
}

export interface ImportLine {
  line: number;
  namesOnly: boolean;
  reExport: boolean;
  specifier: string;
  /** The import loads nothing at run time: a `import type`/`export type`
   * statement, or one whose every specifier carries an inline `type`. */
  typeOnly: boolean;
}

export interface ImportIssue {
  line: number;
  message: string;
}

const isFolder = (alias: Alias): boolean => alias.name.endsWith("/");

/** Translate between alias names and targets while folder aliases keep suffixes. */
const across =
  (
    from: keyof Alias,
    to: keyof Alias,
  ): ((alias: Alias, text: string) => string | null) =>
  (alias: Alias, text: string): string | null => {
    if (!isFolder(alias)) return text === alias[from] ? alias[to] : null;
    if (!text.startsWith(alias[from])) return null;
    return alias[to] + text.slice(alias[from].length);
  };

const pathFor = across("name", "target");

const nameFor = across("target", "name");

/** Whether people write this alias rather than a JSX transform. */
const isSpellable = (alias: Alias): boolean =>
  isFolder(alias) || !alias.name.includes("/");

const spellingFor = (alias: Alias, path: string): string | null =>
  isSpellable(alias) ? nameFor(alias, path) : null;

/** Find the best non-null answer from the alias table. */
const bestFromAliases = <T>(
  aliases: Alias[],
  answerFrom: (alias: Alias) => T | null,
  beats: (answer: T, best: T) => boolean,
): T | null =>
  mapNotNullish(answerFrom)(aliases).reduce<T | null>(
    (best, answer) => (best === null || beats(answer, best) ? answer : best),
    null,
  );

/** Resolve a specifier through its longest matching alias. */
export const resolveSpecifier = (
  aliases: Alias[],
  specifier: string,
): string | null => {
  const best = bestFromAliases(
    aliases,
    (alias) => {
      const path = pathFor(alias, specifier);
      return path === null ? null : { length: alias.name.length, path };
    },
    (answer, best) => answer.length > best.length,
  );
  return best === null ? null : best.path;
};

/** Choose the shortest alias, then the first in alphabetical order. */
export const bestSpelling = (aliases: Alias[], path: string): string | null =>
  bestFromAliases(
    aliases,
    (alias) => spellingFor(alias, path),
    (spelling, best) =>
      spelling.length < best.length ||
      (spelling.length === best.length && spelling < best),
  );

const moduleLineFrom = (
  content: string,
  statement: ParsedStatement,
): ImportLine | null => {
  if (statement.type === "ImportDeclaration") {
    const beforeSource = blankSpans(
      content.slice(statement.start, statement.source.start),
      true,
    );
    return {
      line: lineAt(content, statement.start),
      namesOnly:
        /\bfrom\s*$/.test(beforeSource) &&
        statement.specifiers.every(({ type }) => type === "ImportSpecifier"),
      reExport: false,
      specifier: statement.source.value,
      typeOnly:
        statement.importKind === "type" ||
        (statement.specifiers.length > 0 &&
          statement.specifiers.every(
            (specifier) =>
              specifier.type === "ImportSpecifier" &&
              specifier.importKind === "type",
          )),
    };
  }
  if (
    statement.type !== "ExportNamedDeclaration" &&
    statement.type !== "ExportAllDeclaration"
  ) {
    return null;
  }
  if (statement.source === null) return null;
  return {
    line: lineAt(content, statement.start),
    namesOnly: false,
    reExport: true,
    specifier: statement.source.value,
    typeOnly:
      statement.exportKind === "type" ||
      (statement.type === "ExportNamedDeclaration" &&
        statement.specifiers.length > 0 &&
        statement.specifiers.every(({ exportKind }) => exportKind === "type")),
  };
};

export const topLevelImports = (file: string, content: string): ImportLine[] =>
  mapNotNullish((statement: ParsedStatement) =>
    moduleLineFrom(content, statement),
  )(parseProgram(file, content).body);

/** Find named imports that can merge. Namespace imports remain separate. */
const findSplitImports = (imports: ImportLine[]): ImportIssue[] => {
  const bySpecifier = Map.groupBy(
    imports.filter((entry) => !entry.reExport),
    (entry) => entry.specifier,
  );
  return [...bySpecifier].flatMap(([specifier, group]) =>
    group.length < 2 || !group.every((entry) => entry.namesOnly)
      ? []
      : [
          {
            line: group[1]!.line,
            message: `imports "${specifier}" again — merge into one statement, marking the type-only names with an inline \`type\``,
          },
        ],
  );
};

/**
 * Flat top-level buckets inside `src/` and `test/` whose files are independent
 * modules rather than one cohesive topic folder. Every other directory inside
 * `src/` or `test/` uses `./` for direct siblings instead of spelling out its
 * `#` alias.
 */
/* jscpd:ignore-start -- static data, not code */
const FLAT_BUCKETS = new Set([
  "src/features",
  "src/features/admin",
  "src/features/api",
  "src/features/app",
  "src/features/public",
  "src/shared",
  "src/shared/db",
  "src/ui",
  "src/ui/client",
  "src/ui/templates",
  "src/ui/templates/admin",
  "src/ui/templates/public",
  "test/blackbox",
  "test/integration",
  "test/integration/server",
  "test/scripts",
  "test/shared",
  "test/shared/db",
  "test/test-utils",
  "test/ui/client",
  "test/ui/templates",
  "test/ui/templates/admin",
  "test/ui/templates/public",
]);
/* jscpd:ignore-end */

const SIBLING_DIR_PATTERN = /(?:^|\/)((?:src|test)\/.+)\/[^/]+$/;

const siblingFolderOf = (file: string): string | null => {
  const folder = SIBLING_DIR_PATTERN.exec(file)?.[1];
  return folder && !FLAT_BUCKETS.has(folder) ? folder : null;
};

const sameFolderSpelling = (
  folder: string,
  resolvedPath: string,
): string | null => {
  const prefix = `./${folder}/`;
  if (!resolvedPath.startsWith(prefix)) return null;
  const tail = resolvedPath.slice(prefix.length);
  return tail.includes("/") ? null : `./${tail}`;
};

const findLongSpellings = (
  file: string,
  aliases: Alias[],
  imports: ImportLine[],
): ImportIssue[] => {
  const folder = siblingFolderOf(file);
  return mapNotNullish((entry: ImportLine): ImportIssue | null => {
    const path = resolveSpecifier(aliases, entry.specifier);
    if (path === null) return null;
    const best =
      (folder ? sameFolderSpelling(folder, path) : null) ??
      bestSpelling(aliases, path);
    if (best === null || best === entry.specifier) return null;
    return {
      line: entry.line,
      message: `imports "${entry.specifier}" — write "${best}" instead`,
    };
  })(imports);
};

export const findImportIssues = (
  file: string,
  content: string,
  aliases: Alias[],
): ImportIssue[] => {
  const imports = topLevelImports(file, content);
  return [
    ...findSplitImports(imports),
    ...findLongSpellings(file, aliases, imports),
  ].toSorted(byLine);
};

export const formatIssue = (file: string, issue: ImportIssue): string =>
  `${file}:${issue.line} ${issue.message}`;
