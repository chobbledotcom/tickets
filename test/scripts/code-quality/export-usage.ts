/**
 * Test-only-export detection logic for the code-quality suite.
 */

import { compact } from "#fp";
import {
  codeOnly,
  codeOnlyCorpus,
  usageOnly,
} from "#test/scripts/code-quality/code-only.ts";

const EXPORT_PATTERNS = [
  /^export\s+(?:const|let)\s+(\w+)/gm,
  /^export\s+(?:async\s+)?function\s+(\w+)/gm,
  /^export\s+class\s+(\w+)/gm,
];

const RE_EXPORT_PATTERN = /^export\s+\{[^}]+\}\s+from\s+['"]/m;

/** Every directly-exported symbol name declared in `content`. */
export const extractExports = (content: string): string[] =>
  EXPORT_PATTERNS.flatMap((pattern) =>
    [...content.matchAll(pattern)].map((match) => match[1]!.trim()),
  );

/**
 * Whether the code-only text credits `symbolName` with a same-file use
 * beyond its own declaration line.
 */
export const isUsedInSameFile = (
  symbolName: string,
  content: string,
): boolean => {
  const declares = new RegExp(
    `^export\\s+(?:async\\s+)?(?:const|let|function|class)\\s+${symbolName}\\b`,
  );
  const usage = new RegExp(`\\b${symbolName}\\b`);
  return usageOnly(content)
    .split("\n")
    .some((line) => !declares.test(line) && usage.test(line));
};

const IMPORT_CLAUSES =
  /import\s*\{([^}]*)\}|(?:const|let|var)\s*\{([^{}]*)\}\s*=\s*await\s+import\(|(?:lazyExport|routeFromModule|getPostRoute)\(\s*\(\)\s*=>\s*import\([^)]+\),\s*"(\w+)"(?:\s*,\s*"(\w+)")?|routerFromModule\(\s*\(\)\s*=>\s*import\([^)]+\),\s*\(\s*\{([^{}]*)\}\s*\)\s*=>/g;

const clauseNames = (clause: RegExpMatchArray): string[] => {
  if (clause[3] !== undefined) return compact([clause[3], clause[4]]);
  const braced = (clause[1] ?? clause[2] ?? clause[5])!;
  return compact(
    braced
      .split(",")
      .map((item) => item.replace(/^\s*type\s+/, "").match(/\w+/)?.[0]),
  );
};

/** Whether `content` imports `symbolName` via a named `import { … }` clause,
 * a destructured `await import(…)`, or a `lazyExport` name. */
export const isSymbolImported = (
  symbolName: string,
  content: string,
): boolean =>
  [...codeOnly(content).matchAll(IMPORT_CLAUSES)].some((clause) =>
    clauseNames(clause).includes(symbolName),
  );

const importedSymbolsCache = new WeakMap<Map<string, string>, Set<string>>();

/** Every source-side name an IMPORT_CLAUSES clause pulls in across `contents`. */
export const importedSymbolsOf = (
  contents: Map<string, string>,
): Set<string> => {
  const cached = importedSymbolsCache.get(contents);
  if (cached) return cached;
  const symbols = new Set(
    [...codeOnlyCorpus(contents).values()].flatMap((content) =>
      [...content.matchAll(IMPORT_CLAUSES)].flatMap(clauseNames),
    ),
  );
  // single-assignment-ignore: cache corpus symbol index
  importedSymbolsCache.set(contents, symbols);
  return symbols;
};

/** The JSX runtime module that TypeScript's react-jsx transform imports from. */
const JSX_RUNTIME_FILE = /(?:^|\/)src\/shared\/jsx\/jsx-runtime\.ts$/;

/** Whether any .tsx file uses JSX fragment shorthand (<>), which TypeScript
 * compiles to an implicit Fragment import from the JSX runtime module. */
const usesJsxFragment = (tsxContents: Map<string, string>): boolean =>
  [...codeOnlyCorpus(tsxContents).values()].some((content) =>
    content.includes("<>"),
  );

/**
 * Whether `symbolName` (exported from `sourceFile`) is used anywhere in
 * production code.
 */
export const isUsedInProductionCode = (
  symbolName: string,
  sourceFile: string,
  srcContents: Map<string, string>,
  tsxContents: Map<string, string>,
  productionEntryContents: Map<string, string>[] = [],
): boolean => {
  const sourceContent = srcContents.get(sourceFile)!;
  if (isUsedInSameFile(symbolName, sourceContent)) return true;
  return (
    (symbolName === "Fragment" &&
      JSX_RUNTIME_FILE.test(sourceFile) &&
      usesJsxFragment(tsxContents)) ||
    importedSymbolsOf(srcContents).has(symbolName) ||
    importedSymbolsOf(tsxContents).has(symbolName) ||
    productionEntryContents.some((contents) =>
      importedSymbolsOf(contents).has(symbolName),
    )
  );
};

/** Whether `symbolName` is imported by any test file in `testContents`. */
export const isUsedInTests = (
  symbolName: string,
  testContents: Map<string, string>,
): boolean => importedSymbolsOf(testContents).has(symbolName);

/** Whether `content` is primarily a re-export (aggregation) module. */
export const isPrimarilyReExportModule = (content: string): boolean => {
  if (!RE_EXPORT_PATTERN.test(content)) return false;
  const lines = content.split("\n");
  const exportLines = lines.filter((l) => l.startsWith("export"));
  const reExportLines = lines.filter((l) =>
    /^export\s+\{[^}]+\}\s+from\s+['"]/.test(l),
  );
  return reExportLines.length > exportLines.length / 2;
};

/**
 * Test-only-export violations for one source file: exports that are imported by
 * tests but never used in production.
 */
export const findTestOnlyExportViolations = (
  sourceFile: string,
  relativePath: string,
  srcContents: Map<string, string>,
  tsxContents: Map<string, string>,
  testContents: Map<string, string>,
  allowedHooks: string[],
  productionEntryContents: Map<string, string>[] = [],
): string[] => {
  const content = srcContents.get(sourceFile)!;
  if (isPrimarilyReExportModule(content)) return [];
  return extractExports(content)
    .filter(
      (exportName) => !allowedHooks.includes(`${relativePath}:${exportName}`),
    )
    .filter(
      (exportName) =>
        !isUsedInProductionCode(
          exportName,
          sourceFile,
          srcContents,
          tsxContents,
          productionEntryContents,
        ) && isUsedInTests(exportName, testContents),
    )
    .map(
      (exportName) =>
        `${relativePath}: "${exportName}" is exported but only used in tests`,
    );
};
