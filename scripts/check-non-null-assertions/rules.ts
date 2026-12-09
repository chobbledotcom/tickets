// effects: pure
/**
 * No non-null assertion operators (`!`) in `src/`.
 *
 * A postfix `!` silences TypeScript without proving the value is present at
 * runtime. Use `requireValue`, `requiredMapValue`, destructuring, or explicit
 * narrowing instead.
 */

import { nodeRule } from "#scripts/node-rule.ts";

/** Find every non-null assertion (`TSNonNullExpression`) in one file. */
export const findIssues = nodeRule(
  (node) => node.type === "TSNonNullExpression",
  {
    fix: "narrow the value, destructure, or call requireValue / requiredMapValue",
    problem:
      "non-null assertion (!) hides a possible undefined or null at runtime",
    rule: "non-null-assertion",
  },
);
