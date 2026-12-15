/**
 * Visit every node in one parsed program, depth-first, parents before
 * children. One mechanism behind every AST-walking check rule, so the tree
 * walks cannot drift apart.
 */

import { lazyRef } from "#fp";

/** One node of a parsed program, read as a record. */
export type ProgramNode = Record<string, unknown>;

type CachedWalk = { nodes: readonly ProgramNode[]; root: unknown };

const [getCachedWalk, setCachedWalk] = lazyRef<CachedWalk | undefined>(
  () => undefined,
);

const isObject = (value: unknown): value is object =>
  value !== null && typeof value === "object";

const collectNodes = (
  node: object,
  out: ProgramNode[],
  skip?: (record: ProgramNode) => boolean,
): void => {
  if (Array.isArray(node)) {
    for (const child of node) {
      if (isObject(child)) collectNodes(child, out, skip);
    }
    return;
  }
  const record = node as ProgramNode;
  if (skip?.(record)) return;
  // single-assignment-ignore: builds flat node list in O(n)
  out.push(record);
  for (const key in record) {
    const value = record[key];
    if (isObject(value)) collectNodes(value, out, skip);
  }
};

const collectRoot = (
  node: object,
  skip?: (record: ProgramNode) => boolean,
): ProgramNode[] => {
  const out: ProgramNode[] = [];
  collectNodes(node, out, skip);
  return out;
};

/** Every object node in `node`, depth-first, parents before children. When
 * `skip` returns true for a node, that node and its subtree are omitted.
 * Reuses the flattened node list when consecutive unskipped calls inspect
 * the same root. */
export const nodesOf = (
  node: unknown,
  skip?: (record: ProgramNode) => boolean,
): readonly ProgramNode[] => {
  if (skip === undefined) {
    const cached = getCachedWalk();
    if (cached !== undefined && cached.root === node) return cached.nodes;
  }
  const nodes = isObject(node) ? collectRoot(node, skip) : [];
  if (skip === undefined) setCachedWalk({ nodes, root: node });
  return nodes;
};

/** Walk every node in `tree`, visiting each object node once. */
export const walkNodes = (
  node: unknown,
  visit: (node: ProgramNode) => void,
): void => {
  for (const child of nodesOf(node)) visit(child);
};
