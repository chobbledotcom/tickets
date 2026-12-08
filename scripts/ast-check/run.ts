/**
 * Shared IO runner for every declarative check in `AST_RULES`.
 */

import type { CheckOutput } from "#scripts/check-report.ts";
import { perFileCheck } from "#scripts/check-runner.ts";
import { collectGateScriptFiles } from "#scripts/walk-files.ts";
import { AST_RULES, AstRuleNameSchema, parseAstRuleName } from "./rules.ts";

/** Parse the CLI rule name and run that check, returning exit code 2 on an
 * unknown name. */
export const runAstCheckCli = (
  rawName: string | undefined,
  roots: readonly string[],
  out: CheckOutput,
): Promise<number> => {
  const name = parseAstRuleName(rawName);
  if (name === null) {
    out.logError(
      `Unknown AST check: ${rawName ?? "(none)"}. Name one of: ${AstRuleNameSchema.options.join(", ")}.`,
    );
    return Promise.resolve(2);
  }
  const { findIssues, guide, noun, success } = AST_RULES[name];
  return perFileCheck(collectGateScriptFiles, findIssues, {
    guide,
    noun,
    success,
  })(roots, out);
};
