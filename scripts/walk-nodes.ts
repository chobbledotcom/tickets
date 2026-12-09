/**
 * Visit every node in one parsed program, depth-first, parents before
 * children. One mechanism behind every AST-walking check rule, so the tree
 * walks cannot drift apart.
 */

/** One node of a parsed program, read as a record. */
export type ProgramNode = Record<string, unknown>;

/** Every object node in `node`, depth-first, parents before children. When
 * `skip` returns true for a node, that node and its subtree are omitted. */
export function* nodesOf(
  node: unknown,
  skip?: (record: ProgramNode) => boolean,
): Generator<ProgramNode> {
  if (Array.isArray(node)) {
    for (const child of node) yield* nodesOf(child, skip);
    return;
  }
  if (node === null || typeof node !== "object") return;
  const record = node as ProgramNode;
  if (skip?.(record)) return;
  yield record;
  for (const value of Object.values(record)) yield* nodesOf(value, skip);
}

/** Walk every node in `tree`, visiting each object node once. */
export const walkNodes = (
  node: unknown,
  visit: (node: ProgramNode) => void,
): void => {
  for (const child of nodesOf(node)) visit(child);
};
