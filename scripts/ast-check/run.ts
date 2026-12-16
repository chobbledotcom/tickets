/**
 * Shared IO runner for every declarative check in `AST_RULES`. Supports
 * running one rule by name or every registered rule in one shared file-read
 * and AST-parse pass (`--all`).
 */

import { groupToMap, mapSequential, requiredMapValue } from "#fp";
import type { CheckOutput } from "#scripts/check-report.ts";
import {
  type Collector,
  fileFindingLines,
  reportFound,
} from "#scripts/check-runner.ts";
import { remembered } from "#shared/remembered.ts";
import {
  AST_RULES,
  type AstRuleName,
  AstRuleNameSchema,
  parseAstRuleName,
} from "./rules.ts";

type RuleFinding = { readonly line: string; readonly name: AstRuleName };

type RuleFiles = {
  readonly allFiles: readonly string[];
  readonly filesByRule: ReadonlyMap<AstRuleName, ReadonlySet<string>>;
};

/** Gather per-rule file membership and the sorted union of every file to read. */
const collectRuleFiles = async (
  names: readonly AstRuleName[],
  rootsOverride?: readonly string[],
): Promise<RuleFiles> => {
  const collectByRoot = remembered((collect: Collector) =>
    remembered((root: string) => collect(root)),
  );
  const entries = await mapSequential(
    async (name: AstRuleName): Promise<readonly [AstRuleName, string[]]> => {
      const rule = AST_RULES[name];
      const perRoot = await mapSequential(collectByRoot(rule.collect))(
        rootsOverride ?? rule.roots,
      );
      return [name, perRoot.flat()];
    },
  )(names);
  const filesByRule = new Map<AstRuleName, ReadonlySet<string>>(
    entries.map(([name, files]) => [name, new Set(files)]),
  );
  const allFiles = [
    ...new Set(entries.flatMap(([, files]) => files)),
  ].toSorted();
  return { allFiles, filesByRule };
};

/** Read one file and collect the formatted findings of every rule scanning it. */
const findingsInFile =
  (
    names: readonly AstRuleName[],
    filesByRule: ReadonlyMap<AstRuleName, ReadonlySet<string>>,
  ) =>
  async (file: string): Promise<RuleFinding[]> => {
    const content = await Deno.readTextFile(file);
    const activeRules = names.filter((name) =>
      requiredMapValue(filesByRule, name).has(file),
    );
    return activeRules.flatMap((name) => {
      const lines = fileFindingLines(
        file,
        AST_RULES[name].findIssues(file, content),
      );
      return lines.map((line) => ({ line, name }));
    });
  };

/** Read each file once and run every applicable rule over its text. */
const scanFiles = async (
  names: readonly AstRuleName[],
  { allFiles, filesByRule }: RuleFiles,
): Promise<ReadonlyMap<AstRuleName, string[]>> => {
  const perFile = await mapSequential(findingsInFile(names, filesByRule))(
    allFiles,
  );
  const grouped = groupToMap(
    (finding: RuleFinding) => finding.name,
    (finding: RuleFinding) => finding.line,
  )(perFile.flat());
  return new Map(names.map((name) => [name, grouped.get(name) ?? []]));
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
  const ruleFiles = await collectRuleFiles(names, rootsOverride);
  const findingsByRule = await scanFiles(names, ruleFiles);
  const codes = names.map((name) =>
    reportFound(out, requiredMapValue(findingsByRule, name), AST_RULES[name]),
  );
  return codes.some((code) => code !== 0) ? 1 : 0;
};
