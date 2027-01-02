// effects: pure
/**
 * Declarative registry of per-file code checks.
 *
 * Adding a new per-file gate means adding one rule module and one entry here,
 * then invoking `scripts/ast-check.ts <name>` from `deno.json`. The valid rule
 * names, CLI validation, and `--all` single-pass run derive from `AST_RULES`
 * automatically.
 */

import * as v from "valibot";
import * as aliases from "#scripts/check-aliases/rules.ts";
import { isShippedMigration } from "#scripts/check-comments/run.ts";
import { findCommentSteIssues } from "#scripts/check-comments/ste.ts";
import * as doubleCasts from "#scripts/check-double-casts/rules.ts";
import * as emptyCatch from "#scripts/check-empty-catch/rules.ts";
import * as fileLengths from "#scripts/check-file-lengths/rules.ts";
import * as groupByCallback from "#scripts/check-groupby-callback/rules.ts";
import * as nonNullAssertions from "#scripts/check-non-null-assertions/rules.ts";
import * as nulCompositeKeys from "#scripts/check-nul-composite-keys/rules.ts";
import * as presenceAssertions from "#scripts/check-presence-assertions/rules.ts";
import * as quadraticAccumulation from "#scripts/check-quadratic-accumulation/rules.ts";
import * as rawJsonParse from "#scripts/check-raw-json-parse/rules.ts";
import * as resultSentences from "#scripts/check-result-sentences/rules.ts";
import type { Collector, PerFileFinding } from "#scripts/check-runner.ts";
import * as unboundedRecursion from "#scripts/check-unbounded-recursion/rules.ts";
import { SOURCE_DIRS } from "#scripts/source-dirs.ts";
import {
  collectGateFiles,
  collectGateScriptFiles,
  collectTestFiles,
} from "#scripts/walk-files.ts";
import { parseOrNull } from "#shared/validation/parse.ts";

/** One declarative per-file check specification. */
export interface AstRuleSpec {
  readonly collect: Collector;
  readonly findIssues: (file: string, content: string) => PerFileFinding[];
  readonly guide: string;
  readonly noun: string;
  readonly roots: readonly string[];
  readonly success: string;
}

type RuleCopy = Omit<AstRuleSpec, "collect" | "roots">;

const gateScriptRule =
  (roots: readonly string[]) =>
  (rule: RuleCopy): AstRuleSpec => ({
    ...rule,
    collect: collectGateScriptFiles,
    roots,
  });

const srcRule = gateScriptRule(["src"]);
const sourceTreesRule = gateScriptRule(SOURCE_DIRS);

/* jscpd:ignore-start -- static data, not code */
/** Every registered per-file check. */
export const AST_RULES = {
  aliases: sourceTreesRule({
    findIssues: aliases.findIssues,
    guide: '"No aliases" in AGENTS.md',
    noun: "alias",
    success: "Every name says what it names.",
  }),
  "comment-ste": srcRule({
    findIssues: (file, content) =>
      isShippedMigration(file) ? [] : findCommentSteIssues(content),
    guide: '"Simplified Technical English" in AGENTS.md',
    noun: "comment-language",
    success: "Every comment in src passes the comment-language checks.",
  }),
  "double-casts": sourceTreesRule({
    findIssues: doubleCasts.findIssues,
    guide: '"Offensive Programming" in AGENTS.md',
    noun: "double-cast",
    success: "No file casts through `unknown`.",
  }),
  "empty-catch": sourceTreesRule({
    findIssues: emptyCatch.findIssues,
    guide: '"Offensive Programming" in AGENTS.md',
    noun: "empty-catch",
    success: "Every catch block says what it does with the error.",
  }),
  "file-lengths": {
    collect: collectGateFiles,
    findIssues: fileLengths.findIssues,
    guide: '"Keep code and test files under ~400 lines" in AGENTS.md',
    noun: "file-length",
    roots: SOURCE_DIRS,
    success: "Every source file sits at or under the 500-line limit.",
  },
  "groupby-callback": srcRule({
    findIssues: groupByCallback.findIssues,
    guide: '"Wrap Map.groupBy callbacks" in AGENTS.md',
    noun: "bare Map.groupBy callback",
    success: "Every Map.groupBy call uses an explicit callback.",
  }),
  "non-null-assertions": srcRule({
    findIssues: nonNullAssertions.findIssues,
    guide: '"No non-null assertions" in AGENTS.md',
    noun: "non-null assertion",
    success: "No non-null assertions remain in src/.",
  }),
  "nul-composite-keys": srcRule({
    findIssues: nulCompositeKeys.findIssues,
    guide: '"No NUL-delimited composite keys" in AGENTS.md',
    noun: "NUL-delimited composite key",
    success: "No template literal joins values with a NUL delimiter.",
  }),
  "presence-assertions": {
    collect: collectTestFiles,
    findIssues: presenceAssertions.findIssues,
    guide: '"Test Quality Standards" in AGENTS.md',
    noun: "presence-only assertion",
    roots: ["test"],
    success: "No test file holds a presence-only assertion.",
  },
  "quadratic-accumulation": srcRule({
    findIssues: quadraticAccumulation.findIssues,
    guide: '"No quadratic collection copies" in AGENTS.md',
    noun: "quadratic collection copy",
    success: "No reduce or lazyRef rebuilds a collection on every step.",
  }),
  "raw-json-parse": srcRule({
    findIssues: rawJsonParse.findIssues,
    guide: '"One shared JSON boundary" in AGENTS.md',
    noun: "raw JSON.parse try/catch",
    success: "Every boundary JSON parse uses #shared/read-json.ts.",
  }),
  "result-sentences": srcRule({
    findIssues: resultSentences.findIssues,
    guide: '"A result holds no sentence" in AGENTS.md',
    noun: "sentence in a result",
    success: "No result holds a sentence, and no template prints a raw error.",
  }),
  "unbounded-recursion": srcRule({
    findIssues: unboundedRecursion.findIssues,
    guide: '"No unmarked self-recursion" in AGENTS.md',
    noun: "unbounded recursion finding",
    success: "No unmarked self-recursive calls remain in src/.",
  }),
} as const satisfies Record<string, AstRuleSpec>;
/* jscpd:ignore-end */

/** Valid per-file check names, derived from `AST_RULES`. */
export type AstRuleName = keyof typeof AST_RULES;

/** Valibot schema validating a CLI rule name against `AST_RULES`. */
export const AstRuleNameSchema = v.picklist(
  Object.keys(AST_RULES) as [AstRuleName, ...AstRuleName[]],
);

/** Parse a CLI argument into a registered rule name, or null. */
export const parseAstRuleName = (
  candidate: string | undefined,
): AstRuleName | null => parseOrNull(AstRuleNameSchema, candidate);
