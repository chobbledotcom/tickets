/**
 * Visit every node in one parsed program, depth-first, parents before
 * children. One mechanism behind every AST-walking check rule, so the tree
 * walks cannot drift apart.
 */

/** One node of a parsed program, read as a record. */
export type ProgramNode = Record<string, unknown>;

/** Every object node in `node`, depth-first, parents before children. */
export function* nodesOf(node: unknown): Generator<ProgramNode> {
  if (Array.isArray(node)) {
    for (const child of node) yield* nodesOf(child);
    return;
  }
  if (node === null || typeof node !== "object") return;
  const record = node as ProgramNode;
  yield record;
  for (const value of Object.values(record)) yield* nodesOf(value);
}

/** Walk every node in `tree`, visiting each object node once. */
export const walkNodes = (
  node: unknown,
  visit: (node: ProgramNode) => void,
): void => {
  for (const child of nodesOf(node)) visit(child);
};
