/**
 * Block the presence-only `toBeDefined()` matcher in the test tree.
 *
 * Every `toBeDefined()` call in a test file is a finding. The check has no
 * exceptions list (see "Test Quality Standards" in AGENTS.md). The exact
 * matcher `toBeUndefined()` stays allowed where the code documents an absent
 * value, so the check names `toBeDefined` alone.
 */

import { memberPropertyName, nodeRule } from "#scripts/node-rule.ts";
import type { ProgramNode } from "#scripts/walk-nodes.ts";

const isPresenceAssertion = (node: ProgramNode): boolean =>
  node.type === "CallExpression" &&
  (node.arguments as unknown[]).length === 0 &&
  memberPropertyName(node.callee as ProgramNode) === "toBeDefined";

/** Every zero-argument `.toBeDefined()` call in one test file, in line order. */
export const findIssues = nodeRule(isPresenceAssertion, {
  fix: "assert the value, shape, or invariant instead",
  problem: "presence-only assertion: toBeDefined() checks presence alone",
  rule: "presence-only",
});
