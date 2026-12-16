// effects: pure
/**
 * The rule behind `deno task check:single-assignment` (see "Assign once,
 * mutate nothing" in AGENTS.md). A name that is assigned once, and a value
 * that nobody changes in place, let a reader trust the line they read. This
 * module finds each place that breaks that, and reads the marker comment that
 * covers a place that must stay.
 */

import {
  evaluateIgnoreMarkers,
  type MarkerProblem,
} from "#scripts/ignore-markers.ts";
import { lineAt } from "#scripts/line-column.ts";
import { memberPropertyName } from "#scripts/node-rule.ts";
import { parseModule } from "#scripts/parse-program.ts";
import { nodesOf, type ProgramNode } from "#scripts/walk-nodes.ts";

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

/* jscpd:ignore-start -- static data, not code */
/** Platform Web/DOM API receivers whose mutation methods (`headers.set`,
 * `searchParams.set`, `classList.add`, `formData.set`, `caches.delete`) have
 * no immutable counterpart. */
const PLATFORM_MUTABLE_RECEIVERS: ReadonlySet<string> = new Set([
  "caches",
  "classList",
  "formData",
  "headers",
  "searchParams",
]);

/** Platform DOM property-map receivers whose fields are written or deleted
 * directly (`el.dataset.state = "ready"`, `delete el.dataset.uploading`,
 * `el.style.opacity = "0"`). */
const DOM_PROPERTY_RECEIVERS: ReadonlySet<string> = new Set([
  "dataset",
  "style",
]);

/** Unambiguous DOM/Web element properties with no immutable counterpart.
 * Ambiguous names (`value`, `type`, `title`, `open`, `id`, `name`, `action`,
 * `loading`, `href`) stay enforced so plain JS state mutations are never
 * masked. */
const DOM_PROPERTIES: ReadonlySet<string> = new Set([
  "adoptedStyleSheets",
  "alt",
  "async",
  "autoplay",
  "className",
  "controls",
  "defer",
  "disabled",
  "fetchPriority",
  "hidden",
  "innerHTML",
  "muted",
  "onload",
  "placeholder",
  "playsInline",
  "preload",
  "rel",
  "required",
  "returnValue",
  "src",
  "srcObject",
  "tabIndex",
  "textContent",
]);
/* jscpd:ignore-end */

/** Whether a member expression targets an unambiguous DOM property write. */
const isDomPropertyWrite = (target: ProgramNode): boolean => {
  if (DOM_PROPERTY_RECEIVERS.has(receiverName(target))) return true;
  const name = memberPropertyName(target);
  return name !== null && DOM_PROPERTIES.has(name);
};

/** The trailing identifier name of a call's receiver (`a.b.headers.set` → `"headers"`),
 * or `""` when the receiver is neither a plain identifier nor a plain member. */
const receiverName = (callee: ProgramNode): string => {
  const receiver = callee.object as ProgramNode;
  if (receiver.type === "Identifier") return receiver.name as string;
  return memberPropertyName(receiver) ?? "";
};

/** The method a call names when it calls a member by a plain name, such as
 * `xs.push(1)`. A computed name has no plain name. */
const calledMethod = (call: ProgramNode): string | undefined => {
  const callee = call.callee as ProgramNode;
  const name = memberPropertyName(callee);
  if (name === null) return;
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
      const left = node.left as ProgramNode;
      if (left.type !== "MemberExpression") return null;
      return isDomPropertyWrite(left) ? null : "property-assignment";
    },
  ],
  [
    "CallExpression",
    (node) => METHOD_KINDS.get(calledMethod(node) ?? "") ?? null,
  ],
  [
    "UnaryExpression",
    (node) => {
      if (node.operator !== "delete") return null;
      const arg = node.argument as ProgramNode;
      return arg.type === "MemberExpression" &&
        DOM_PROPERTY_RECEIVERS.has(receiverName(arg))
        ? null
        : "delete-operator";
    },
  ],
  ["UpdateExpression", () => "update-expression"],
  [
    "VariableDeclaration",
    (node) => (node.kind === "let" ? "let-declaration" : null),
  ],
]);

/** Every site in one program, in source order. */
const placedSites = (program: unknown): PlacedSite[] =>
  nodesOf(program)
    .flatMap((node) => {
      const kind = DETECTORS.get(node.type as string)?.(node) ?? null;
      return kind === null ? [] : [{ kind, start: node.start as number }];
    })
    .toSorted((left, right) => left.start - right.start);

/** What one file holds. A parse failure throws and names the file. */
export const analyzeFile = (file: string, content: string): FileAnalysis => {
  const { comments, program } = parseModule(file, content);
  const sites = placedSites(program).map(({ kind, start }) => ({
    kind,
    line: lineAt(content, start),
  }));
  const { coveredLines, markerProblems } = evaluateIgnoreMarkers(
    "single-assignment-ignore",
    content,
    comments,
    new Set(sites.map(({ line }) => line)),
  );
  return {
    markerProblems,
    sites: sites.filter(({ line }) => !coveredLines.has(line)),
  };
};
