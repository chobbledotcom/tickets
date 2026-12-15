/**
 * Shared IO runner for every declarative check in `AST_RULES`. Supports
 * running one rule by name or every registered rule in one shared file-read
 * and AST-parse pass (`--all`).
 */

import { requiredMapValue } from "#fp";
import type { CheckOutput } from "#scripts/check-report.ts";
import {
  type Collector,
  fileFindingLines,
  reportFound,
} from "#scripts/check-runner.ts";
import {
  AST_RULES,
  type AstRuleName,
  AstRuleNameSchema,
  parseAstRuleName,
} from "./rules.ts";

type WalkCache = Map<Collector, Map<string, string[]>>;

/** Collect files for `(collect, root)` once per run so rules sharing a tree
 * and collector reuse the same directory walk. */
const collectCached = async (
  cache: WalkCache,
  collect: Collector,
  root: string,
): Promise<string[]> => {
  const existing = cache.get(collect);
  const byRoot = existing ?? new Map<string, string[]>();
  // single-assignment-ignore: caches directory walks by collector across rules
  if (existing === undefined) cache.set(collect, byRoot);
  const cached = byRoot.get(root);
  if (cached !== undefined) return cached;
  const files = await collect(root);
  // single-assignment-ignore: caches directory walks by root across rules
  byRoot.set(root, files);
  return files;
};

/** Collect every file a rule scans across its configured roots. */
const collectRoots = async (
  cache: WalkCache,
  collect: Collector,
  roots: readonly string[],
): Promise<string[]> => {
  const gathered: string[] = [];
  for (const root of roots) {
    const files = await collectCached(cache, collect, root);
    // single-assignment-ignore: appends collected paths for one rule
    gathered.push(...files);
  }
  return gathered;
};

/** Gather per-rule file membership and the sorted union of every file to read. */
const collectRuleFiles = async (
  names: readonly AstRuleName[],
  rootsOverride?: readonly string[],
): Promise<{
  allFiles: string[];
  filesByRule: ReadonlyMap<AstRuleName, ReadonlySet<string>>;
}> => {
  const cache: WalkCache = new Map();
  const filesByRule = new Map<AstRuleName, ReadonlySet<string>>();
  const allFiles = new Set<string>();
  for (const name of names) {
    const rule = AST_RULES[name];
    const roots = rootsOverride ?? rule.roots;
    const files = await collectRoots(cache, rule.collect, roots);
    // single-assignment-ignore: records per-rule file membership for single pass
    filesByRule.set(name, new Set(files));
    for (const file of files) {
      // single-assignment-ignore: builds union of scanned files in O(1)
      allFiles.add(file);
    }
  }
  return { allFiles: [...allFiles].toSorted(), filesByRule };
};

/** Read each file once and run every applicable rule over its text. */
const scanFiles = async (
  allFiles: readonly string[],
  names: readonly AstRuleName[],
  filesByRule: ReadonlyMap<AstRuleName, ReadonlySet<string>>,
): Promise<ReadonlyMap<AstRuleName, string[]>> => {
  const findingsByRule = new Map<AstRuleName, string[]>(
    names.map((name) => [name, []]),
  );
  for (const file of allFiles) {
    const content = await Deno.readTextFile(file);
    for (const name of names) {
      if (!requiredMapValue(filesByRule, name).has(file)) continue;
      // single-assignment-ignore: collects per-rule findings in single pass
      requiredMapValue(findingsByRule, name).push(
        ...fileFindingLines(file, AST_RULES[name].findIssues(file, content)),
      );
    }
  }
  return findingsByRule;
};

const resolveRuleNames = (
  rawName: string | undefined,
): readonly AstRuleName[] | null => {
  if (rawName === "--all") return AstRuleNameSchema.options;
  const name = parseAstRuleName(rawName);
  return name === null ? null : [name];
};

/** Parse the CLI rule name (`--all` or one rule) and run the matching check(s),
 * returning exit code 2 on an unknown name. */
export const runAstCheckCli = async (
  rawName: string | undefined,
  out: CheckOutput,
  rootsOverride?: readonly string[],
): Promise<number> => {
  const names = resolveRuleNames(rawName);
  if (names === null) {
    out.logError(
      `Unknown AST check: ${rawName ?? "(none)"}. Name one of: --all, ${AstRuleNameSchema.options.join(", ")}.`,
    );
    return 2;
  }
  const { allFiles, filesByRule } = await collectRuleFiles(
    names,
    rootsOverride,
  );
  const findingsByRule = await scanFiles(allFiles, names, filesByRule);
  const codes = names.map((name) =>
    reportFound(out, requiredMapValue(findingsByRule, name), AST_RULES[name]),
  );
  return codes.some((code) => code !== 0) ? 1 : 0;
};
