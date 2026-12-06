/**
 * File discovery and line/file pattern detectors for the code-quality suite.
 */

import { join } from "node:path";

/** Recursively collect every file under `dir` whose name ends with `ext`. */
export const getAllFilesWithExt = async (
  dir: string,
  ext: string,
): Promise<string[]> => {
  const entries = await Array.fromAsync(Deno.readDir(dir));
  const groups = await Promise.all(
    entries.map((entry): Promise<string[]> => {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory) return getAllFilesWithExt(fullPath, ext);
      return Promise.resolve(entry.name.endsWith(ext) ? [fullPath] : []);
    }),
  );
  return groups.flat();
};

const FORBIDDEN_PATTERNS = [
  {
    description: "Module-level Map (use database instead)",
    pattern: /^(?:export\s+)?(?:const|let)\s+\w+\s*=\s*new\s+Map\s*[<(]/m,
  },
  {
    description: "Module-level Set (use database instead)",
    pattern: /^(?:export\s+)?(?:const|let)\s+\w+\s*=\s*new\s+Set\s*[<(]/m,
  },
  {
    description: "Module-level typed Map (use database instead)",
    pattern: /^(?:export\s+)?(?:const|let)\s+\w+\s*:\s*Map\s*</m,
  },
  {
    description: "Module-level typed Set (use database instead)",
    pattern: /^(?:export\s+)?(?:const|let)\s+\w+\s*:\s*Set\s*</m,
  },
];

/**
 * Violations of the in-memory-state rule for a single source file. `allowedFiles`
 * is the src-relative allow-list of files permitted to hold module-level state.
 */
export const findInMemoryStateViolations = (
  relativePath: string,
  content: string,
  allowedFiles: string[],
): string[] =>
  allowedFiles.includes(relativePath)
    ? []
    : FORBIDDEN_PATTERNS.filter(({ pattern }) => pattern.test(content)).map(
        ({ description }) => `${relativePath}: ${description}`,
      );

const RAW_DB_PATTERN = /getDb\(\)\.(?:execute|batch)\s*\(/;

/**
 * The violation message for a file that calls `getDb().execute/.batch` directly,
 * or `null` when the file is clean or on the `allowed` prefix list.
 */
export const findRawDbViolation = (
  relativePath: string,
  content: string,
  allowed: string[],
): string | null => {
  if (allowed.some((prefix) => relativePath.startsWith(prefix))) return null;
  if (RAW_DB_PATTERN.test(content)) {
    return `${relativePath}: use execute()/queryOne()/queryAll()/executeBatch() from #shared/db/client.ts instead of getDb().execute/.batch`;
  }
  return null;
};

const ALIASING_PATTERN =
  /^(?:export\s+)?const\s+(\w+)\s*=\s*([a-zA-Z_]\w*)\s*;?\s*(?:\/\/.*)?$/;

/** A single line's aliasing violation, or `null` when the line is fine. */
export const detectAliasing = (
  relativePath: string,
  line: string,
  lineNum: number,
): string | null => {
  const match = line.match(ALIASING_PATTERN);
  if (!match) return null;
  const [, varName, value] = match;
  return `${relativePath}:${lineNum}: const ${varName} = ${value} (use import { ${value} as ${varName} } instead)`;
};

const MODULE_LET_PATTERN = /^(export\s+)?let\s+/;

/** A single line's module-level-let violation, or `null`. */
export const detectModuleLevelLet = (
  relativePath: string,
  line: string,
  lineNum: number,
): string | null => {
  if (!line.match(MODULE_LET_PATTERN)) return null;
  return `${relativePath}:${lineNum}: ${line.slice(
    0,
    50,
  )}... (use const with once()/lazyRef())`;
};

const THEN_PATTERN = /\.then\s*\(/;

/** A single line's `.then()` violation, or `null`. */
export const detectThenUsage = (
  relativePath: string,
  line: string,
  lineNum: number,
): string | null => {
  if (!THEN_PATTERN.test(line)) return null;
  return `${relativePath}:${lineNum}: ${line
    .trim()
    .slice(0, 50)}... (use async/await instead)`;
};
