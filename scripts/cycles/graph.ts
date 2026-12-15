/**
 * The pure core of the import-cycle report: which modules a graph's
 * load-time edges hold in mutual reachability, and how to say that on
 * screen. Data in, data out — the `deno info` read lives in run.ts.
 */

import { fromFileUrl, relative, SEPARATOR } from "@std/path";
import { mapNotNullish, range, requiredMapValue } from "#fp";
import {
  type ModuleGraph,
  runtimeReachableSpecifiers,
  staticImportsBySpecifier,
} from "#scripts/module-graph.ts";

/**
 * The load-time import edges of a graph: which modules reachable at runtime
 * evaluate which others. Keyed and valued by paths relative to `root`.
 * Type-only imports evaluate nothing and dynamic imports are deferred to
 * first use, so neither is an edge — a cycle through either costs no cold
 * start and no load order. Modules only a type import can reach are skipped
 * entirely: they never evaluate, so their inner cycles are not load-order
 * tangles. A module importing itself stays an edge: it is a tangle of one.
 */
export const loadTimeEdges = (
  graph: ModuleGraph,
  root: string,
): Map<string, Set<string>> => {
  const reachable = runtimeReachableSpecifiers(graph);
  const staticImports = staticImportsBySpecifier(graph);
  const localUnderRoot = (specifier: string): string | null => {
    if (!specifier.startsWith("file://") || !reachable.has(specifier)) {
      return null;
    }
    // fromFileUrl decodes the URL: a repo path with a space arrives as
    // %20, and the undecoded form reads as outside the root.
    const path = relative(root, fromFileUrl(specifier));
    // A leading ".." must be the parent escape itself — a name such as
    // ..generated stays a module under the root.
    const escapesRoot = path === ".." || path.startsWith(`..${SEPARATOR}`);
    return escapesRoot ? null : path;
  };
  const pairs = [...staticImports].flatMap(([specifier, imports]) => {
    const from = localUnderRoot(specifier);
    if (from === null) return [];
    return mapNotNullish(localUnderRoot)(imports).map(
      (to) => [from, to] as const,
    );
  });
  return new Map(
    [...Map.groupBy(pairs, ([from]) => from)].map(([from, group]) => [
      from,
      new Set(group.map(([, to]) => to)),
    ]),
  );
};

/** The modules of a graph in the order their imports finish loading: a
 * depth-first walk that records each module after everything it imports.
 * Iterative, so a deep graph cannot overflow the stack. */
const finishOrderOf = (nodeCount: number, importsOf: number[][]): number[] => {
  const seen = new Set<number>();
  const finished: number[] = [];
  const markSeen = (node: number): void => {
    // single-assignment-ignore: records visited DFS node in O(1)
    seen.add(node);
  };
  for (const start of range(0, nodeCount)) {
    if (seen.has(start)) continue;
    markSeen(start);
    const stack: [number, number][] = [[start, 0]];
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      const [node, next] = top;
      if (next < importsOf[node]!.length) {
        // single-assignment-ignore: advances active DFS frame cursor in O(1)
        top[1] = next + 1;
        const target = importsOf[node]![next]!;
        if (!seen.has(target)) {
          markSeen(target);
          // single-assignment-ignore: pushes child frame onto iterative DFS stack
          stack.push([target, 0]);
        }
      } else {
        // single-assignment-ignore: pops completed frame from iterative DFS stack
        stack.pop();
        // single-assignment-ignore: appends completed node to post-order finish list
        finished.push(node);
      }
    }
  }
  return finished;
};

/** The groups of mutually-loading modules, walked off the finish order in
 * reverse: each unvisited module there starts one group. */
const groupsFromFinishOrder = (
  finished: readonly number[],
  importersOf: readonly (readonly number[])[],
): number[][] => {
  const assigned = new Set<number>();
  const claim = (node: number): boolean => {
    if (assigned.has(node)) return false;
    // single-assignment-ignore: records assigned component node in O(1)
    assigned.add(node);
    return true;
  };
  return finished.toReversed().flatMap((start) => {
    if (!claim(start)) return [];
    const group: number[] = [];
    const work = [start];
    while (work.length > 0) {
      // single-assignment-ignore: pops next node from component worklist
      const node = work.pop()!;
      // single-assignment-ignore: appends reached node to component in O(1)
      group.push(node);
      for (const source of importersOf[node]!) {
        if (claim(source)) {
          // single-assignment-ignore: queues unvisited importer onto component worklist
          work.push(source);
        }
      }
    }
    return [group];
  });
};

/**
 * The groups of modules that can each load the other — two or more modules,
 * or one module that imports itself — largest first, each member list
 * sorted. A group is a load-order tangle: any module in it pulls in every
 * other, and the count to work down is the group's size.
 */
export const cyclicGroups = (edges: Map<string, Set<string>>): string[][] => {
  const nodes = [
    ...new Set([
      ...edges.keys(),
      ...[...edges.values()].flatMap((targets) => [...targets]),
    ]),
  ];
  const index = new Map(nodes.map((node, i) => [node, i]));
  const importsOf = nodes.map((node) =>
    [...(edges.get(node) ?? [])]
      .filter((target) => index.has(target))
      .map((target) => requiredMapValue(index, target)),
  );
  const incomingByTarget = Map.groupBy(
    importsOf.flatMap((targets, from) => targets.map((to) => ({ from, to }))),
    ({ to }) => to,
  );
  const importersOf = nodes.map(
    (_, node) => incomingByTarget.get(node)?.map(({ from }) => from) ?? [],
  );
  const isTangle = (group: number[]): boolean =>
    group.length > 1 || importsOf[group[0]!]!.includes(group[0]!);
  return groupsFromFinishOrder(
    finishOrderOf(nodes.length, importsOf),
    importersOf,
  )
    .filter(isTangle)
    .map((group) => group.map((node) => nodes[node]!).toSorted())
    .toSorted((a, b) => b.length - a.length);
};

/** The on-screen report: what was measured, and every group it found. */
export const formatCycleReport = (
  edges: Map<string, Set<string>>,
  groups: string[][],
): string =>
  [
    `modules with load-time imports: ${edges.size}`,
    `cyclic groups: ${groups.length}`,
    "",
    "Load-time edges only: type-only imports evaluate nothing and dynamic",
    "imports are deferred, so neither creates a load-order cycle.",
    ...groups.flatMap((group) => [
      "",
      `== group of ${group.length} ==`,
      ...group.map((member) => `  ${member}`),
    ]),
  ].join("\n");
