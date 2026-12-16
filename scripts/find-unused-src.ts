/**
 * Finds src/ exports that are only used in test/ files but never in other src/ files.
 *
 * Three checks:
 * 1. File-level: src/ files imported by test/ but never by other src/ files
 * 2. Export-level: individual named exports from src/ only used in test/
 * 3. Dead code: src/ files not imported by anything
 *
 * Handles both static imports and dynamic `await import("...")` calls.
 * Also scans scripts/ for build entry points.
 *
 * Usage: deno task find-unused-src
 */

import { dirname, relative, resolve } from "@std/path";
import { flatMap, groupToMap, sumOf } from "#fp";
import { mapConcurrent } from "#shared/concurrency.ts";
import { projectRoot } from "./project-root.ts";
import { collectSourceFiles } from "./walk-files.ts";

const READ_CONCURRENCY = 32;

// Read and parse deno.json import map
const denoConfig = JSON.parse(
  await Deno.readTextFile(resolve(projectRoot, "deno.json")),
);
const importMapRaw: Record<string, string> = denoConfig.imports ?? {};

// Build alias-to-path mapping for local aliases, longest alias first so more
// specific aliases match first
const aliasMap = Object.entries(importMapRaw)
  .flatMap(([alias, target]) =>
    typeof target === "string" && target.startsWith("./")
      ? [{ alias, path: target.replace(/^\.\//, "") }]
      : [],
  )
  .toSorted((a, b) => b.alias.length - a.alias.length);

/** Resolve an import specifier to a relative file path (from project root) */
/** Try to resolve a specifier via the alias map */
function resolveAlias(specifier: string): string | null {
  for (const { alias, path: aliasPath } of aliasMap) {
    if (alias.endsWith("/") && specifier.startsWith(alias)) {
      return aliasPath + specifier.slice(alias.length);
    }
    if (specifier === alias) return aliasPath;
  }
  return null;
}

function resolveImport(specifier: string, fromFile: string): string | null {
  const aliased = resolveAlias(specifier);
  if (aliased) return aliased;

  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const fromDir = dirname(fromFile);
    const resolved = resolve(projectRoot, fromDir, specifier);
    return relative(projectRoot, resolved);
  }

  return null;
}

/** Read a project-relative source file as UTF-8 text. */
const readSource = async (filePath: string): Promise<string> =>
  Deno.readTextFile(resolve(projectRoot, filePath));

/** Split a comma-separated `a, b as c` list into bare names, dropping aliases. */
const splitAliasedNames = (raw: string): string[] =>
  raw
    .split(",")
    .map((n: string) =>
      n
        .trim()
        .replace(/\s+as\s+\w+/, "")
        .trim(),
    )
    .filter(Boolean);

/** Collect every project-relative .ts/.tsx file beneath `dir`, sorted. */
const collectTreeFiles = async (dir: string): Promise<string[]> =>
  (await collectSourceFiles(resolve(projectRoot, dir))).map((file) =>
    relative(projectRoot, file),
  );

/** Collect one `{ names, specifier }` entry per match of an import regex;
 * `read` says which capture groups carry the named imports and the specifier. */
const importsFromMatches = (
  content: string,
  regex: RegExp,
  read: (match: RegExpMatchArray) => {
    namedImports: string;
    specifier: string;
  },
): { specifier: string; names: string[] }[] =>
  [...content.matchAll(regex)].map((match) => {
    const { namedImports, specifier } = read(match);
    return { names: splitAliasedNames(namedImports), specifier };
  });

// Static imports/exports:
//   import { a, b } from "specifier"
//   import name from "specifier"
//   import * as name from "specifier"
//   import "specifier"
//   import type { a } from "specifier"
//   export { a } from "specifier"
const staticRegex =
  /(?:import|export)\s+(?:type\s+)?(?:\{([^}]*)\}|(\*\s+as\s+\w+)|\w+)?\s*(?:,\s*\{([^}]*)\})?\s*(?:from\s+)?["']([^"']+)["']/g;

// Dynamic imports:
//   const { a, b } = await import("specifier")
//   await import("specifier")
//   () => import("specifier")
const dynamicRegex =
  /(?:const\s+\{([^}]*)\}\s*=\s*(?:await\s+)?)?import\(\s*["']([^"']+)["']\s*\)/g;

/** Extract both static and dynamic import specifiers from a file */
async function extractImports(
  filePath: string,
): Promise<{ specifier: string; names: string[] }[]> {
  const content = await readSource(filePath);
  return [
    ...importsFromMatches(content, staticRegex, (match) => ({
      namedImports: (match[1] || "") + (match[3] || ""),
      specifier: match[4]!,
    })),
    ...importsFromMatches(content, dynamicRegex, (match) => ({
      namedImports: match[1] || "",
      specifier: match[2]!,
    })),
  ];
}

/** Patterns that match named export declarations */
const EXPORT_PATTERNS: RegExp[] = [
  /export\s+function\s+(\w+)/g,
  /export\s+(?:const|let|var)\s+(\w+)/g,
  /export\s+class\s+(\w+)/g,
  /export\s+(?:type|interface)\s+(\w+)/g,
  /export\s+enum\s+(\w+)/g,
];

/** Extract names from `export { a, b as c }` blocks (not re-exports) */
const extractBraceExports = (content: string): string[] =>
  flatMap((m: RegExpMatchArray) => splitAliasedNames(m[1]!))([
    ...content.matchAll(/export\s+\{([^}]+)\}(?!\s*from)/g),
  ]);

/** Extract exported names from a file */
async function extractExports(filePath: string): Promise<string[]> {
  const content = await readSource(filePath);
  return [
    ...new Set([
      ...EXPORT_PATTERNS.flatMap((pattern) =>
        [...content.matchAll(pattern)].map((m) => m[1]!),
      ),
      ...extractBraceExports(content),
      ...(/export\s+default\s/.test(content) ? ["default"] : []),
    ]),
  ];
}

// ---- Main analysis ----

console.log("Scanning codebase...\n");

const srcFiles = (await collectTreeFiles("src")).filter(
  (f) => !f.startsWith("src/ui/static/") && !f.endsWith(".d.ts"),
);
// Test utilities now live under test/ (test/test-utils/), so they are part of
// the test file set rather than a separate src group.
const testFiles = await collectTreeFiles("test");
const scriptFiles = await collectTreeFiles("scripts");
const allFiles = [...srcFiles, ...testFiles, ...scriptFiles];

// Known entry points and docs files used outside the import graph
const entryPoints = new Set([
  "src/index.ts", // deno task start
  "src/desktop.ts", // deno task build:desktop
  "src/edge.ts", // esbuild entry for Bunny CDN
  "src/fp.ts", // import map root alias
  "src/doc.ts", // deno doc generation
  "src/shared/jsx/jsx-dev-runtime.ts", // jsxImportSource compiler config
  ...srcFiles.filter((f) => f.startsWith("src/docs/")),
]);

type ImportInfo = { file: string; names: string[] };

const srcFileSet = new Set(srcFiles);

const resolveSrcTarget = (resolved: string): string =>
  [resolved, `${resolved}.ts`, `${resolved}.tsx`, `${resolved}/index.ts`].find(
    (candidate) => srcFileSet.has(candidate),
  ) ?? resolved;

const importRecords = (
  await mapConcurrent(READ_CONCURRENCY, async (file: string) =>
    (
      await extractImports(file)
    ).flatMap(({ specifier, names }) => {
      const resolved = resolveImport(specifier, file);
      if (!resolved?.startsWith("src/")) return [];
      const target = resolveSrcTarget(resolved);
      const info: ImportInfo = { file, names };
      const bucket = file.startsWith("test/")
        ? "test"
        : file.startsWith("src/") || file.startsWith("scripts/")
          ? "src"
          : null;
      return bucket === null ? [] : [{ bucket, info, target }];
    }),
  )(allFiles)
).flat();

const importersByBucket = (bucket: "src" | "test"): Map<string, ImportInfo[]> =>
  groupToMap(
    (record: { info: ImportInfo; target: string }) => record.target,
    (record: { info: ImportInfo; target: string }) => record.info,
  )(importRecords.filter((record) => record.bucket === bucket));

const importedBySrc = importersByBucket("src");
const importedByTest = importersByBucket("test");

/** The src/ and test/ importers recorded for one source file. */
const importersOf = (
  srcFile: string,
): { src: ImportInfo[]; test: ImportInfo[] } => ({
  src: importedBySrc.get(srcFile) ?? [],
  test: importedByTest.get(srcFile) ?? [],
});

// Files eligible for the "imported only by tests" and "dead code" checks:
// entry points and browser-only client code are expected to sit outside the
// module graph, so they are never reported.
const candidateSrcFiles = srcFiles.filter(
  (f) => !entryPoints.has(f) && !f.startsWith("src/ui/client/"),
);

/** True when `srcFile` is imported by neither src/ nor test/ files. */
const isNeverImported = (srcFile: string): boolean => {
  const { src, test } = importersOf(srcFile);
  return src.length === 0 && test.length === 0;
};

/** Print one check's banner heading. */
const printHeading = (title: string): void => {
  const bar = "═".repeat(63);
  console.log(bar);
  console.log(`  ${title}`);
  console.log(`${bar}\n`);
};

/** Close a check's section: "None found." or its total, e.g. "Total: 3 file(s)".
 * `prefix` carries the dead-code check's extra blank line before its total. */
const printTotal = (count: number, unit: string, prefix = ""): void => {
  console.log(
    count === 0 ? "  None found.\n" : `${prefix}  Total: ${count} ${unit}(s)\n`,
  );
};

const withImporters = (files: readonly string[]) =>
  files.map((srcFile) => ({ srcFile, ...importersOf(srcFile) }));

// ---- Check 1: Files only imported from tests ----
printHeading("FILES imported by test/ but NEVER by other src/ files");

const testOnlyFiles = withImporters(candidateSrcFiles).filter(
  ({ src, test }) => src.length === 0 && test.length > 0,
);

for (const { srcFile, test: testImporters } of testOnlyFiles) {
  const testFileList = [...new Set(testImporters.map((i) => i.file))];
  console.log(`  ${srcFile}`);
  for (const tf of testFileList) {
    console.log(`    <- ${tf}`);
  }
  console.log();
}

printTotal(testOnlyFiles.length, "file");

// ---- Check 2: Individual exports only used in tests ----
printHeading("EXPORTS used in test/ but NEVER in other src/ files");

const sharedSrcFiles = withImporters(srcFiles).filter(
  ({ src, test }) => src.length > 0 && test.length > 0,
);

const testOnlyExportReports = (
  await mapConcurrent(
    READ_CONCURRENCY,
    async ({
      src: srcImporters,
      srcFile,
      test: testImporters,
    }: {
      src: ImportInfo[];
      srcFile: string;
      test: ImportInfo[];
    }) => {
      const fileExports = await extractExports(srcFile);
      if (fileExports.length === 0) return null;
      const namesUsedBySrc = new Set(srcImporters.flatMap((i) => i.names));
      const namesUsedByTest = new Set(testImporters.flatMap((i) => i.names));
      const testOnlyExports = fileExports.filter(
        (name) => !namesUsedBySrc.has(name) && namesUsedByTest.has(name),
      );
      return testOnlyExports.length === 0
        ? null
        : { srcFile, testImporters, testOnlyExports };
    },
  )(sharedSrcFiles)
).filter((report) => report !== null);

for (const {
  srcFile,
  testImporters,
  testOnlyExports,
} of testOnlyExportReports) {
  console.log(`  ${srcFile}:`);
  for (const name of testOnlyExports) {
    const usedIn = testImporters
      .filter((i) => i.names.includes(name))
      .map((i) => i.file);
    console.log(`    ${name}`);
    for (const tf of usedIn) {
      console.log(`      <- ${tf}`);
    }
  }
  console.log();
}

printTotal(
  sumOf(
    (report: { testOnlyExports: string[] }) => report.testOnlyExports.length,
  )(testOnlyExportReports),
  "export",
);

// ---- Check 3: Files not imported by anything (dead code) ----
printHeading("FILES not imported by anything (potential dead code)");

const deadFiles = candidateSrcFiles.filter(isNeverImported);
for (const srcFile of deadFiles) {
  console.log(`  ${srcFile}`);
}

printTotal(deadFiles.length, "file", "\n");
