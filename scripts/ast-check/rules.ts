// effects: pure
/**
 * Declarative registry of per-file AST checks over `src/`.
 *
 * Adding a new AST gate means adding one rule module and one entry here, then
 * invoking `scripts/ast-check.ts <name>` from `deno.json`. The valid rule
 * names and CLI validation derive from `AST_RULES` automatically.
 */

import * as v from "valibot";
import * as groupByCallback from "#scripts/check-groupby-callback/rules.ts";
import * as nonNullAssertions from "#scripts/check-non-null-assertions/rules.ts";
import * as nulCompositeKeys from "#scripts/check-nul-composite-keys/rules.ts";
import * as quadraticAccumulation from "#scripts/check-quadratic-accumulation/rules.ts";
import * as rawJsonParse from "#scripts/check-raw-json-parse/rules.ts";
import * as resultSentences from "#scripts/check-result-sentences/rules.ts";
import type { PerFileFinding } from "#scripts/check-runner.ts";
import * as unboundedRecursion from "#scripts/check-unbounded-recursion/rules.ts";

/** One declarative AST check specification. */
export interface AstRuleSpec {
  readonly findIssues: (file: string, content: string) => PerFileFinding[];
  readonly guide: string;
  readonly noun: string;
  readonly success: string;
}

/* jscpd:ignore-start -- static data, not code */
/** Every registered per-file AST check over `src/`. */
export const AST_RULES = {
  "groupby-callback": {
    findIssues: groupByCallback.findIssues,
    guide: '"Wrap Map.groupBy callbacks" in AGENTS.md',
    noun: "bare Map.groupBy callback",
    success: "Every Map.groupBy call uses an explicit callback.",
  },
  "non-null-assertions": {
    findIssues: nonNullAssertions.findIssues,
    guide: '"No non-null assertions" in AGENTS.md',
    noun: "non-null assertion",
    success: "No non-null assertions remain in src/.",
  },
  "nul-composite-keys": {
    findIssues: nulCompositeKeys.findIssues,
    guide: '"No NUL-delimited composite keys" in AGENTS.md',
    noun: "NUL-delimited composite key",
    success: "No template literal joins values with a NUL delimiter.",
  },
  "quadratic-accumulation": {
    findIssues: quadraticAccumulation.findIssues,
    guide: '"No quadratic collection copies" in AGENTS.md',
    noun: "quadratic collection copy",
    success: "No reduce or lazyRef rebuilds a collection on every step.",
  },
  "raw-json-parse": {
    findIssues: rawJsonParse.findIssues,
    guide: '"One shared JSON boundary" in AGENTS.md',
    noun: "raw JSON.parse try/catch",
    success: "Every boundary JSON parse uses #shared/read-json.ts.",
  },
  "result-sentences": {
    findIssues: resultSentences.findIssues,
    guide: '"A result holds no sentence" in AGENTS.md',
    noun: "sentence in a result",
    success: "No result holds a sentence, and no template prints a raw error.",
  },
  "unbounded-recursion": {
    findIssues: unboundedRecursion.findIssues,
    guide: '"No unbounded recursion" in AGENTS.md',
    noun: "unbounded recursion finding",
    success: "No unmarked self-recursive calls remain in src/.",
  },
} as const satisfies Record<string, AstRuleSpec>;
/* jscpd:ignore-end */

/** Valid AST check names, derived from `AST_RULES`. */
export type AstRuleName = keyof typeof AST_RULES;

/** Valibot schema validating a CLI rule name against `AST_RULES`. */
export const AstRuleNameSchema = v.picklist(
  Object.keys(AST_RULES) as [AstRuleName, ...AstRuleName[]],
);

/** Parse a CLI argument into a registered AST rule name, or null. */
export const parseAstRuleName = (
  candidate: string | undefined,
): AstRuleName | null => {
  const result = v.safeParse(AstRuleNameSchema, candidate);
  return result.success ? result.output : null;
};
