// effects: pure
/** Graph traversal helpers over directed adjacency functions. */

import { iterateUntil } from "#fp";
import { requireValue } from "#shared/required-value.ts";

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

/** The chain from `start` up to its root, `start` first. `parentOf` answers
 *  null for a root and undefined for a node it does not hold. The chain
 *  leaves out a node it does not hold, and stops at a repeated node. */
export const parentChain = <Node>(
  start: Node,
  parentOf: (node: Node) => Node | null | undefined,
): Node[] => {
  const seen = new Set<Node>();
  return iterateUntil<Node | null, Node[]>(start, (current) => {
    const parent = current === null ? undefined : parentOf(current);
    if (current === null || parent === undefined || seen.has(current)) {
      return { done: true, value: [...seen] };
    }
    // single-assignment-ignore: records visited chain nodes in O(1)
    seen.add(current);
    return { done: false, next: parent };
  });
};

type Visit<Node> = { readonly node: Node; readonly finished: boolean };
type Neighbours<Node> = (node: Node) => readonly Node[];

const visitChildren = <Node>(
  stack: Visit<Node>[],
  children: readonly Node[],
) => {
  for (const node of children) {
    // single-assignment-ignore: stack holds unfinished graph work
    stack.push({ finished: false, node });
  }
};

/** Reverse finish order puts parents before children on a graph without loops. */
export const finishOrder = <Node>(
  nodes: Iterable<Node>,
  outgoing: Neighbours<Node>,
): Node[] => {
  const seen = new Set<Node>();
  const order: Node[] = [];
  const visitFrom = (root: Node) => {
    const stack: Visit<Node>[] = [{ finished: false, node: root }];
    while (stack.length > 0) {
      // single-assignment-ignore: stack holds unfinished graph work
      const visit = requireValue(stack.pop(), "DFS stack empty");
      if (visit.finished) {
        // single-assignment-ignore: collect each node once
        order.push(visit.node);
        continue;
      }
      if (seen.has(visit.node)) continue;
      // single-assignment-ignore: mark each node once
      seen.add(visit.node);
      // single-assignment-ignore: defer until descendants finish
      stack.push({ finished: true, node: visit.node });
      visitChildren(stack, outgoing(visit.node));
    }
  };
  for (const root of nodes) visitFrom(root);
  // single-assignment-ignore: reverse the new finish order
  return order.reverse();
};

/** Give mutually reachable nodes one component in linear time. */
export const strongComponents = <Node>(
  nodes: Iterable<Node>,
  outgoing: Neighbours<Node>,
  incoming: Neighbours<Node>,
): ReadonlyMap<Node, Node> => {
  const components = new Map<Node, Node>();
  for (const root of finishOrder(nodes, outgoing)) {
    const stack = [root];
    while (stack.length > 0) {
      // single-assignment-ignore: stack holds unfinished graph work
      const node = stack.pop();
      if (node === undefined || components.has(node)) continue;
      // single-assignment-ignore: each node belongs to one component
      components.set(node, root);
      for (const parent of incoming(node)) {
        // single-assignment-ignore: stack holds unfinished graph work
        stack.push(parent);
      }
    }
  }
  return components;
};
