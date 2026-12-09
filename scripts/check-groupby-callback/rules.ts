/**
 * No bare function references passed directly to `Map.groupBy`.
 *
 * `Map.groupBy(items, fn)` invokes `fn(item, index)`, silently leaking the
 * array index as a second argument. Pass an explicit unary arrow function
 * `(item) => fn(item)` instead.
 */

import { isStaticMemberCall, nodeRule } from "#scripts/node-rule.ts";
import type { ProgramNode } from "#scripts/walk-nodes.ts";

const isMapGroupByCall = isStaticMemberCall("Map", "groupBy");

/** Whether `node` is `Map.groupBy(items, fn)` with a bare reference callback. */
const isBareGroupByCallback = (node: ProgramNode): boolean => {
  if (!isMapGroupByCall(node)) return false;
  const callback = (node.arguments as ProgramNode[])[1];
  return (
    callback?.type === "Identifier" || callback?.type === "MemberExpression"
  );
};

/** Every bare `Map.groupBy` callback reference in one file, in line order. */
export const findIssues = nodeRule(isBareGroupByCallback, {
  fix: "wrap the callback as `(item) => fn(item)` so Map.groupBy does not pass the index as argument 2",
  problem:
    "`Map.groupBy` passes `(item, index)`, leaking the index into a bare function reference",
  rule: "bare-groupby-callback",
});
