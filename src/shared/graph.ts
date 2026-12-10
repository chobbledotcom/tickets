// effects: pure
/** Graph traversal helpers over directed adjacency functions. */

import { iterateUntil } from "#fp";

/** Every node reachable from `start` along `neighborsOf` (excluding `start`).
 *  Uses iterative BFS so cycles terminate in O(V + E). */
export const reachableFrom = <Node>(
  start: Node,
  neighborsOf: (node: Node) => readonly Node[],
): ReadonlySet<Node> => {
  const seen = new Set<Node>([start]);
  const found = new Set<Node>();
  const visit = (node: Node): Node => {
    // single-assignment-ignore: BFS visited set keeps traversal O(V+E)
    seen.add(node);
    // single-assignment-ignore: collects reachable nodes in O(n)
    found.add(node);
    return node;
  };
  return iterateUntil<readonly Node[], ReadonlySet<Node>>(
    [start],
    (frontier) => {
      const next = frontier.flatMap((node) =>
        neighborsOf(node)
          .filter((neighbor) => !seen.has(neighbor))
          .map(visit),
      );
      return next.length === 0
        ? { done: true, value: found }
        : { done: false, next };
    },
  );
};
