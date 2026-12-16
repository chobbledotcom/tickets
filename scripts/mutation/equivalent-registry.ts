import { isAbsolute, relative, resolve, SEPARATOR } from "@std/path";
import { compact, mapSequential, requiredMapValue, unique } from "#fp";
import { readTextFileOrNull } from "#scripts/not-found.ts";
import { seenBefore } from "#shared/seen-before.ts";
import { generateMutants, type Mutant } from "./generate.ts";
import {
  mutantKeyForPath,
  type ParsedIgnoreLine,
  parseIgnoreLine,
  registryFilePath,
} from "./ignore.ts";
import type { WrittenFile } from "./snapshot-copy-back.ts";

interface RegistryFile {
  before: string;
  chunks: string[];
  file: string;
}

interface PhysicalEntry extends ParsedIgnoreLine {
  chunk: string;
  index: number;
  line: string;
  registry: number;
}

export interface ResolvedEntry extends PhysicalEntry {
  file: string;
  mutant: Mutant;
  original: string;
}

export interface SourceMutants {
  file: string;
  mutants: ReadonlyMap<string, Mutant>;
  original: string;
}

interface EquivalentRegistry {
  missing: PhysicalEntry[];
  registries: RegistryFile[];
  resolved: ResolvedEntry[];
}

export interface RegistryScope {
  ignoreFiles: (string | URL)[];
  root: string;
  sources?: readonly string[];
}

export const registryEntryId = ({ registry, index }: PhysicalEntry): string =>
  `${registry}:${index}`;

/** Registry chunk ids and verbatim lines for a set of entries. */
export const summarizeEntries = (
  entries: readonly PhysicalEntry[],
): { chunks: Set<string>; lines: string[] } => ({
  chunks: new Set(entries.map(registryEntryId)),
  lines: entries.map(({ line }) => line),
});

export const whyPathUnusable = (
  sourcePath: string,
  root: string,
): string | null => {
  if (isAbsolute(sourcePath)) return "path must be relative to the project";
  const canonical = relative(root, resolve(root, sourcePath));
  if (canonical === ".." || canonical.startsWith(`..${SEPARATOR}`)) {
    return "path escapes the project";
  }
  if (canonical === "") return "path must name a file";
  return canonical === sourcePath
    ? null
    : `path must be written as "${canonical}"`;
};

const requireSourcePath = (sourcePath: string, root: string): void => {
  const problem = whyPathUnusable(sourcePath, root);
  if (problem !== null) {
    throw new Error(`Equivalent-mutant ${problem}: ${sourcePath}`);
  }
};

const readRegistryFile = async (
  path: string | URL,
  root: string,
): Promise<RegistryFile> => {
  const file = resolve(root, registryFilePath(path));
  const before = await Deno.readTextFile(file);
  return {
    before,
    chunks: before.match(/[^\n]*\n|[^\n]+$/g) ?? [],
    file: relative(root, file),
  };
};

const readPhysicalEntries = (registries: RegistryFile[]): PhysicalEntry[] => {
  const isDuplicate = seenBefore();
  return registries.flatMap(({ chunks }, registry) =>
    chunks.flatMap((chunk, index) => {
      const line = chunk.replace(/\r?\n$/, "");
      if (line.trim() === "" || line.trimStart().startsWith("#")) return [];
      const parsed = parseIgnoreLine(line);
      if (!parsed) {
        throw new Error(`Malformed equivalent-mutant entry: ${line}`);
      }
      if (isDuplicate(parsed.key)) {
        throw new Error(`Duplicate equivalent-mutant entry: ${parsed.key}`);
      }
      return [{ ...parsed, chunk, index, line, registry }];
    }),
  );
};

const readSourceMutants = async (
  root: string,
  sourcePath: string,
): Promise<SourceMutants | null> => {
  const file = resolve(root, sourcePath);
  const original = await readTextFileOrNull(file);
  if (original === null) return null;
  const mutants = new Map(
    generateMutants(original, file, true).map((mutant) => [
      mutantKeyForPath(sourcePath, mutant),
      mutant,
    ]),
  );
  return { file, mutants, original };
};

/** Read each distinct source path once and index its exhaustive mutants. */
export const readSourceMutantsByPath = async (
  root: string,
  sourcePaths: readonly string[],
): Promise<Map<string, SourceMutants | null>> =>
  new Map(
    await mapSequential(
      async (sourcePath: string): Promise<[string, SourceMutants | null]> => [
        sourcePath,
        await readSourceMutants(root, sourcePath),
      ],
    )(unique([...sourcePaths])),
  );

/** Load every registry line, but only read source files in scope. */
export const readEquivalentRegistry = async ({
  ignoreFiles,
  root,
  sources,
}: RegistryScope): Promise<EquivalentRegistry> => {
  const scope = new Set(sources);
  for (const source of scope) requireSourcePath(source, root);
  const registries = await Promise.all(
    ignoreFiles.map((path) => readRegistryFile(path, root)),
  );
  const entries = readPhysicalEntries(registries).filter(
    (entry) => scope.size === 0 || scope.has(entry.sourcePath),
  );
  const sourcePaths = unique(entries.map(({ sourcePath }) => sourcePath));
  for (const sourcePath of sourcePaths) requireSourcePath(sourcePath, root);
  const bySource = await readSourceMutantsByPath(root, sourcePaths);
  const classified = entries.map((entry) => {
    const source = requiredMapValue(bySource, entry.sourcePath);
    const mutant = source?.mutants.get(entry.key);
    return source === null || mutant === undefined
      ? { entry, resolved: null }
      : {
          entry,
          resolved: {
            ...entry,
            file: source.file,
            mutant,
            original: source.original,
          },
        };
  });
  return {
    missing: classified.flatMap((item) =>
      item.resolved === null ? [item.entry] : [],
    ),
    registries,
    resolved: compact(classified.map((item) => item.resolved)),
  };
};

/** Keep all text outside the selected lines verbatim. */
export const registryRewrites = (
  registries: RegistryFile[],
  replacements: ReadonlyMap<string, string>,
): WrittenFile[] =>
  registries.flatMap(({ before, chunks, file }, registry) => {
    const after = chunks
      .map((chunk, index) => replacements.get(`${registry}:${index}`) ?? chunk)
      .join("");
    return after === before ? [] : [{ after, before, file }];
  });
