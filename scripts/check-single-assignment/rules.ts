// effects: pure
/**
 * The rule behind `deno task check:single-assignment` (see "Assign once,
 * mutate nothing" in AGENTS.md). A name that is assigned once, and a value
 * that nobody changes in place, let a reader trust the line they read. This
 * module finds each place that breaks that, and reads the marker comment that
 * covers a place that must stay.
 */

import { lineColumnAt } from "#scripts/line-column.ts";
import { parseModule } from "#scripts/parse-program.ts";
import { nodesOf, type ProgramNode } from "#scripts/walk-nodes.ts";
import { requireValue } from "#shared/required-value.ts";

/** What one site does to a value or a name. */
export type MutationKind =
  | "array-mutator"
  | "collection-mutator"
  | "compound-assignment"
  | "delete-operator"
  | "in-place-sort"
  | "let-declaration"
  | "property-assignment"
  | "update-expression";

/** What a reader sees for one kind: the problem and the way out. */
interface MutationWords {
  fix: string;
  problem: string;
}

/* jscpd:ignore-start -- static data, not code */
/** The words of every kind. A kind with no words does not compile. */
export const MUTATIONS: Record<MutationKind, MutationWords> = {
  "array-mutator": {
    fix: "build a new array with map, filter, or a spread",
    problem: "changes an array in place",
  },
  "collection-mutator": {
    fix: "build the whole map or set from its entries once",
    problem: "changes a map, a set, or a similar object in place",
  },
  "compound-assignment": {
    fix: "bind the new value to a new const",
    problem: "assigns a new value to a name that already holds one",
  },
  "delete-operator": {
    fix: "build a new object without the key",
    problem: "deletes a key from an object",
  },
  "in-place-sort": {
    fix: "use toSorted or toReversed",
    problem: "sorts or reverses an array in place",
  },
  "let-declaration": {
    fix: "use const, and build the value in one expression",
    problem: "declares a name that can be assigned again",
  },
  "property-assignment": {
    fix: "build a new object with the property set",
    problem: "assigns to a property of an existing object",
  },
  "update-expression": {
    fix: "bind the new value to a new const",
    problem: "adds to or subtracts from a name in place",
  },
};
/* jscpd:ignore-end */

/** One place that breaks the rule, with the line it starts on. */
export interface Site {
  kind: MutationKind;
  line: number;
}

/** One marker that is wrong. */
export interface MarkerProblem {
  fix: string;
  line: number;
  problem: string;
  rule: "marker-reason" | "unused-marker";
}

/** What one file holds: the sites no marker covers, and the markers that are
 * wrong. */
export interface FileAnalysis {
  markerProblems: MarkerProblem[];
  sites: Site[];
}

/** One site before its line is known. */
interface PlacedSite {
  kind: MutationKind;
  start: number;
}

/** The kind that one method name stands for, when a call to it changes its
 * receiver. The gate reads syntax, so it matches the name. */
const METHOD_KINDS: ReadonlyMap<string, MutationKind> = new Map([
  ...["push", "unshift", "splice", "pop", "shift", "fill", "copyWithin"].map(
    (name) => [name, "array-mutator"] as const,
  ),
  ...["sort", "reverse"].map((name) => [name, "in-place-sort"] as const),
  ...["set", "add", "delete", "clear"].map(
    (name) => [name, "collection-mutator"] as const,
  ),
]);

/** Platform Web/DOM API receivers whose mutation methods (`headers.set`,
 * `searchParams.set`, `classList.add`, `formData.set`) have no immutable
 * counterpart. */
const PLATFORM_MUTABLE_RECEIVERS: ReadonlySet<string> = new Set([
  "classList",
  "formData",
  "headers",
  "searchParams",
]);

/** The trailing identifier name of a call's receiver (`a.b.headers.set` → `"headers"`),
 * or `""` when the receiver is neither a plain identifier nor a plain member. */
const receiverName = (callee: ProgramNode): string => {
  const receiver = callee.object as ProgramNode;
  if (receiver.type === "Identifier") return receiver.name as string;
  if (receiver.type === "MemberExpression" && receiver.computed !== true) {
    const property = receiver.property as ProgramNode;
    if (property.type === "Identifier") return property.name as string;
  }
  return "";
};

/** The method a call names when it calls a member by a plain name, such as
 * `xs.push(1)`. A computed name has no plain name. */
const calledMethod = (call: ProgramNode): string | undefined => {
  const callee = call.callee as ProgramNode;
  if (callee.type !== "MemberExpression" || callee.computed === true) return;
  const property = callee.property as ProgramNode;
  if (property.type !== "Identifier") return;
  const name = property.name as string;
  if (
    METHOD_KINDS.get(name) === "collection-mutator" &&
    PLATFORM_MUTABLE_RECEIVERS.has(receiverName(callee))
  ) {
    return;
  }
  return name;
};

/** The kind one node is, or null when the node breaks no rule. */
type Detector = (node: ProgramNode) => MutationKind | null;

const DETECTORS: ReadonlyMap<string, Detector> = new Map<string, Detector>([
  [
    "AssignmentExpression",
    (node) => {
      if (node.operator !== "=") return "compound-assignment";
      return (node.left as ProgramNode).type === "MemberExpression"
        ? "property-assignment"
        : null;
    },
  ],
  [
    "CallExpression",
    (node) => METHOD_KINDS.get(calledMethod(node) ?? "") ?? null,
  ],
  [
    "UnaryExpression",
    (node) => (node.operator === "delete" ? "delete-operator" : null),
  ],
  ["UpdateExpression", () => "update-expression"],
  [
    "VariableDeclaration",
    (node) => (node.kind === "let" ? "let-declaration" : null),
  ],
]);

/** Every site in one program, in source order. */
const placedSites = (program: unknown): PlacedSite[] =>
  [...nodesOf(program)]
    .flatMap((node) => {
      const kind = DETECTORS.get(node.type as string)?.(node) ?? null;
      return kind === null ? [] : [{ kind, start: node.start as number }];
    })
    .toSorted((left, right) => left.start - right.start);

/** The comment form of a marker: `// single-assignment-ignore: <reason>`. */
const MARKER = /^\s*single-assignment-ignore:(.*)$/;

/** The fewest words a marker's reason holds. */
const MIN_REASON_WORDS = 3;

/** One marker comment and the line it covers. */
interface Marker {
  line: number;
  target: number;
  words: number;
}

/** The comment parts that this module reads. */
interface SourceComment {
  end: number;
  start: number;
  type: string;
  value: string;
}

/** How many words a reason holds. */
const wordCount = (reason: string): number =>
  reason.split(/\s+/).filter((word) => word !== "").length;

/** One marker for one comment, or null when the comment is not a marker. A
 * trailing marker covers its own line. A marker alone on its line covers the
 * line below. */
const markerOf = (content: string, comment: SourceComment): Marker | null => {
  if (comment.type !== "Line") return null;
  const match = MARKER.exec(comment.value);
  if (match === null) return null;
  const { column, line } = lineColumnAt(content, comment.start);
  const before = content.slice(comment.start - (column - 1), comment.start);
  return {
    line,
    target: before.trim() === "" ? line + 1 : line,
    words: wordCount(
      requireValue(match[1], "A marker pattern holds one capture group."),
    ),
  };
};

/** The problems of the markers: a reason that is too short, and a marker that
 * covers no site. */
const markerProblemsOf = (
  markers: readonly Marker[],
  siteLines: ReadonlySet<number>,
): MarkerProblem[] =>
  markers.flatMap((marker) => [
    ...(marker.words < MIN_REASON_WORDS
      ? [
          {
            fix: "write a reason of at least three words",
            line: marker.line,
            problem: `marker holds a reason of ${marker.words} word(s)`,
            rule: "marker-reason" as const,
          },
        ]
      : []),
    ...(siteLines.has(marker.target)
      ? []
      : [
          {
            fix: "delete the marker",
            line: marker.line,
            problem: "marker covers no site",
            rule: "unused-marker" as const,
          },
        ]),
  ]);

/** What one file holds. A parse failure throws and names the file. */
export const analyzeFile = (file: string, content: string): FileAnalysis => {
  const { comments, program } = parseModule(file, content);
  const sites = placedSites(program).map(({ kind, start }) => ({
    kind,
    line: lineColumnAt(content, start).line,
  }));
  const markers = comments.flatMap((comment) => {
    const marker = markerOf(content, comment);
    return marker === null ? [] : [marker];
  });
  const covered = new Set(markers.map(({ target }) => target));
  return {
    markerProblems: markerProblemsOf(
      markers,
      new Set(sites.map(({ line }) => line)),
    ),
    sites: sites.filter(({ line }) => !covered.has(line)),
  };
};
