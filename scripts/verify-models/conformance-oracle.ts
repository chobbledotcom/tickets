import { assert } from "@std/assert";
import { unique } from "#fp";
import { uniqueMapBy } from "#scripts/fp.ts";
import { type TlaToken, tokenizeTla } from "#scripts/tla-cpd/lex.ts";

/** x selects the second word in the string example. */
export type State = { x: boolean; y: boolean; z: number };
type Relation = (state: State) => readonly State[];
export const bits = [false, true];
export const levels = [-1, 0, 1];
const states = bits.flatMap((x) =>
  bits.flatMap((y) => levels.map((z) => ({ x, y, z }))),
);
const code = ({ x, y, z }: State) => Number(x) * 6 + Number(y) * 3 + z + 1;
const truthTable = (relation: Relation) =>
  unique(
    states.flatMap((state) =>
      relation(state).map((after) => 12 * code(state) + code(after)),
    ),
  );

const stateField = (name: string | undefined) =>
  name === "x" || name === "y" || name === "z";

const writeToken = (
  text: string,
  previous: string | undefined,
  afterField: boolean,
  name: string,
  domain: string,
) => {
  const valid =
    name === "InitialValues"
      ? text === ":=" && afterField
      : name !== domain &&
        name !== "Advance" &&
        (text === "'" ? afterField : previous === "'");
  assert(valid, `Invalid state write in ${name}.`);
  return text === "'" ? "" : "=";
};

const observedToken = (
  text: string,
  terms: readonly TlaToken[],
  n: number,
  names: ReadonlySet<string>,
  name: string,
  domain: string,
) => {
  const initial = name === "InitialValues";
  const previous = terms[n - 1]?.text;
  if (text === ":=" || text === "'") {
    const afterField = stateField(previous) && terms[n - 2]?.text !== ".";
    return writeToken(text, previous, afterField, name, domain);
  }
  const next = terms[n + 1]?.text;
  if (previous === "." || next === "|->") return text;
  if (names.has(text)) return `Observed${text}`;
  if (!stateField(text)) return text;
  const primed = next === "'";
  if (primed || initial) {
    assert(
      terms[n + (primed ? 2 : 1)]?.text === ":=",
      `Expected an assignment to ${text} in ${name}.`,
    );
  }
  return primed || name === domain ? `next${text}` : text;
};

/** Only rewrite operator and identifier tokens. Keep the original layout,
 * notably the column of each finite disjunction and every quoted literal. */
const observed = (raw: string, events: string[], domain: string) => {
  const names = new Set(["InitialValues", ...events, "Advance", domain]);
  const tokens = tokenizeTla(raw);
  const starts = tokens.flatMap(({ start, text }, index) =>
    start.column === 1 ? [{ index, text }] : [],
  );
  const definitions = starts.flatMap(({ index, text: name }, i) => {
    if (!names.has(name) || tokens[index + 1]?.text !== "==") return [];
    return [{ end: starts[i + 1]?.index, index, name }];
  });
  const byName = uniqueMapBy(
    definitions,
    ({ name }) => name,
    (name) => {
      throw new Error(`Duplicate conformance definition: ${name}.`);
    },
  );
  assert(byName.size === names.size, "Missing conformance definition.");
  return Array.from(byName.values(), ({ index, name, end }) => {
    const terms = tokens.slice(index, end);
    const copy = terms.map(({ start, text }, n) => {
      const gap = raw.slice(
        terms[n - 1]?.end.position ?? start.position,
        start.position,
      );
      return gap + observedToken(text, terms, n, names, name, domain);
    });
    return copy.join("");
  }).join("\n");
};

type Example = {
  actions: Record<string, Relation>;
  domain: "InDomain" | "Allowed";
  initial: (s: State) => boolean;
  safe: (s: State) => boolean;
  words?: readonly [string, string];
};

/** Candidates include values outside the declared domains. Never encode an
 * outsider as a table index: it could alias a legal state. The real step
 * records its source in the candidate fields and checks the pair in reverse. */
export const relationModule =
  ({ actions, domain, initial, safe, words }: Example) =>
  (name: string, raw: string) => {
    const events = Object.keys(actions);
    const expected = (test: (s: State) => boolean) =>
      states.filter(test).map(code).join(", ");
    const tables = Object.entries(actions).map(([event, action]) => ({
      event,
      pairs: truthTable(action),
    }));
    const pairs = unique(tables.flatMap((t) => t.pairs));
    const allowed = expected(safe);
    const checks: Record<string, string> = {
      Domain: `Observed${domain} <=> (NextInDomain${domain === "InDomain" ? "" : ` /\\ candidateCode \\in {${allowed}}`})`,
      Law: `Allowed <=> (currentCode \\in {${allowed}})`,
      Start: `ObservedInitialValues <=> (currentCode \\in {${expected(initial)}})`,
      ...Object.fromEntries(
        tables.map(({ event, pairs }) => [
          event,
          `Observed${event} <=> (${pairs.length ? `NextInDomain /\\ pairCode \\in {${pairs.join(", ")}}` : "FALSE"})`,
        ]),
      ),
      Advance: `ObservedAdvance <=> (${events.map((event) => `Observed${event}`).join(" \\/ ")})`,
      Pause: "Same",
      Step: `Same \\/ (NextInDomain /\\ (12 * candidateCode + currentCode) \\in {${pairs.join(", ")}})`,
    };
    const probes = Object.keys(checks)
      .map((key) => `"${key}"`)
      .join(", ");
    const laws = Object.entries(checks)
      .map(([key, body]) => `  /\\ (probe = "${key}" => (${body}))`)
      .join("\n");
    const type = words ? "Str" : "Bool";
    const labels = words?.map((word) => JSON.stringify(word)).join(", ");
    const first = words ? `{${labels}}` : "BOOLEAN";
    return `---- MODULE ${name} ----
EXTENDS ${name}Data
VARIABLES
  \\* @type: ${type};
  nextx,
  \\* @type: Bool;
  nexty,
  \\* @type: Int;
  nextz,
  \\* @type: Str;
  probe
${observed(raw, events, domain)}
\\* @type: (${type}, Bool, Int) => Int;
Encode(a,b,c) == (IF ${words ? `a /= ${JSON.stringify(words[0])}` : "a"} THEN 6 ELSE 0) + (IF b THEN 3 ELSE 0) + c + 1
currentCode == Encode(x,y,z)
candidateCode == Encode(nextx,nexty,nextz)
pairCode == 12 * currentCode + candidateCode
Candidates ==
  /\\ nextx \\in ${words ? `{${labels}, "unknown"}` : first} /\\ nexty \\in BOOLEAN /\\ nextz \\in {-2,-1,0,1,2}
  /\\ probe \\in {${probes}}
Universe == x \\in ${first} /\\ y \\in BOOLEAN /\\ z \\in {-1,0,1}
NextInDomain == nextx \\in ${first} /\\ nexty \\in BOOLEAN /\\ nextz \\in {-1,0,1}
Same == <<nextx,nexty,nextz>> = <<x,y,z>>
Init == (Universe \\/ InitialValues) /\\ Candidates /\\ (probe \\in {"Pause", "Step"} => Same)
Safety ==
  /\\ Universe
  /\\ Candidates
  /\\ State = <<x,y,z>>
${laws}
Next ==
  /\\ ((probe = "Step" /\\ Advance) \\/ UNCHANGED State)
  /\\ nextx' := x /\\ nexty' := y /\\ nextz' := z
  /\\ UNCHANGED probe
====\n`;
  };
