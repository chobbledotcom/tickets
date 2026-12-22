import { tlaModule, tlaRecords } from "./data.ts";
import { finiteData } from "./finite.ts";
import {
  add,
  and,
  choose,
  eq,
  every,
  facts,
  gt,
  implies,
  inSet,
  lte,
  machine,
  matchingValues,
  not,
  or,
  select,
  some,
  stillPass,
  values,
} from "./symbolic.ts";

/** These examples have twelve states. Expectations enumerate the full relation,
 * including unsafe sources and every refused pair, without the emitter. */
type State = { x: boolean; y: boolean; z: number };
type Relation = (state: State) => readonly State[];
const bits = [false, true];
const levels = [-1, 0, 1];
const states = bits.flatMap((x) =>
  bits.flatMap((y) => levels.map((z) => ({ x, y, z }))),
);
const code = ({ x, y, z }: State) => Number(x) * 6 + Number(y) * 3 + z + 1;

const truthTable = (relation: Relation) =>
  states.flatMap((state) =>
    relation(state).map((after) => 12 * code(state) + code(after)),
  );

const atLowestLevel: Relation = (s) => (s.z === -1 ? [s] : []);

const symbols = {
  Filtered: atLowestLevel,
  Implication: (s) => (s.x && !s.y ? [] : [s]),
  Increment: (s) =>
    s.z === 1 ? [] : [{ x: s.x && s.y, y: s.x !== s.y, z: s.z + 1 }],
  Indexed: (s) => (s.z === 0 ? [] : [{ ...s, x: s.z === 1 }]),
  Nested: (s) => (s.z === 0 ? [s] : []),
  Pick: (s) =>
    s.x && s.y
      ? [
          { ...s, z: -1 },
          { ...s, z: 1 },
        ]
      : [],
  Reset: (s) => (s.x && s.z <= 0 ? [] : [{ ...s, y: !s.y, z: 0 }]),
  Shift: (s) => (s.z < 0 ? [] : [{ ...s, x: s.x && !s.y, z: s.z - 1 }]),
} satisfies Record<string, Relation>;

const finite = {
  Flip: (s) => (s.x ? [] : [{ ...s, x: true }]),
  Refuse: atLowestLevel,
  SelectLevel: (s) =>
    s.y
      ? [
          { ...s, z: 0 },
          { ...s, z: 1 },
        ]
      : [],
} satisfies Record<string, Relation>;

const finiteSample = () =>
  finiteData("FiniteSample", {
    actions: {
      Flip: [{ when: { x: false }, write: { x: true } }],
      Refuse: [{ when: { z: -1 }, write: {} }],
      SelectLevel: [0, 1].map((z) => ({ when: { y: true }, write: { z } })),
    },
    domains: { x: bits, y: bits, z: levels },
    forbidden: [{ x: true, y: false }],
    initial: { x: false, y: false, z: 0 },
  });

const symbolicSample = () => {
  const m = machine({ x: "Bool", y: "Bool", z: "Int" });
  const { x, y, z } = m.state;
  const signs = values(-1, 1);
  const offsets = values(...levels);
  const schema = { amount: "Int", enabled: "Bool", position: "Int" } as const;
  const entries = facts("Entries", schema);
  const selected = matchingValues(
    entries,
    (row) => row.enabled,
    (row) => row.amount,
  );
  return tlaModule("SymbolicSampleData", [
    tlaRecords("Entries", schema, [
      { amount: -1, enabled: true, position: 1 },
      { amount: 1, enabled: false, position: 2 },
    ]),
    ...m.rules({
      actions: {
        Filtered: m.step(inSet(z, selected), {}),
        Implication: m.step(implies(x, y), {}),
        Increment: m.step(lte(z, 0), {
          x: stillPass(x, y),
          y: select(x, not(y), y),
          z: add(z, 1),
        }),
        Indexed: entries.indexed((row, index) =>
          m.step(and(eq(row.amount, z), eq(row.position, index)), {
            x: eq(index, 2),
          }),
        ),
        Nested: m.step(
          every(offsets, (a) => some(offsets, (b) => eq(add(a, b), z))),
          {},
        ),
        Pick: choose(signs, (n) => m.step(and(x, y), { z: n })),
        Reset: m.step(or(not(x), gt(z, 0)), { y: not(y), z: 0 }),
        Shift: choose(values(-1), (offset) =>
          m.step(gt(z, -1), {
            x: select(x, select(y, false, true), false),
            z: add(z, offset),
          }),
        ),
      },
      safety: and(
        inSet(x, values(...bits)),
        inSet(y, values(...bits)),
        inSet(z, values(...levels)),
        implies(y, x),
      ),
      start: choose(signs, (n) => m.start({ x: false, y: false, z: n })),
    }),
  ]);
};

/** Read the actual emitted assignments as membership tests on a candidate
 * pair. Apalache defines x := e as x = e. Do not rebuild a guard or a frame. */
const comparisons = (
  raw: string,
  actions: Record<string, Relation>,
  initial: (s: State) => boolean,
  safe: (s: State) => boolean,
) => {
  const events = Object.keys(actions);
  const names = ["InitialValues", ...events, "Advance"];
  const definitions = raw.slice(
    raw.indexOf("InitialValues =="),
    raw.lastIndexOf("===="),
  );
  const copy = definitions
    .replaceAll(":=", "=")
    .replace(/\b([xyz])'/g, "next$1")
    .replace(
      new RegExp(
        `\\b(${[...names, "Allowed", "InDomain", "State"].join("|")})\\b`,
        "g",
      ),
      "Observed$1",
    );
  const expected = (test: (s: State) => boolean) =>
    states.filter(test).map(code).join(", ");
  const checks: Record<string, string> = {
    Law: `Allowed <=> (currentCode \\in {${expected(safe)}})`,
    Start: `ObservedInitialValues <=> (currentCode \\in {${expected(initial)}})`,
    ...Object.fromEntries(
      Object.entries(actions).map(([name, action]) => [
        name,
        `Observed${name} <=> (pairCode \\in {${truthTable(action).join(", ")}})`,
      ]),
    ),
    Advance: `ObservedAdvance <=> (${events.map((event) => `Observed${event}`).join(" \\/ ")})`,
  };
  return { checks, copy };
};

/** A selector identifies the failed comparison in the ITF trace. The clean
 * step also executes the original Advance, not its predicate copy. */
const relationModule = (name: string, raw: string) => {
  const { checks, copy } =
    name === "FiniteSample"
      ? comparisons(
          raw,
          finite,
          (s) => !s.x && !s.y && s.z === 0,
          (s) => !s.x || s.y,
        )
      : comparisons(
          raw,
          symbols,
          (s) => !s.x && !s.y && s.z !== 0,
          (s) => !s.y || s.x,
        );
  const probes = Object.keys(checks)
    .map((key) => `"${key}"`)
    .join(", ");
  const laws = Object.entries(checks)
    .map(([key, body]) => `  /\\ (probe = "${key}" => (${body}))`)
    .join("\n");
  return `---- MODULE ${name} ----
EXTENDS ${name}Data
VARIABLES
  \\* @type: Bool;
  nextx,
  \\* @type: Bool;
  nexty,
  \\* @type: Int;
  nextz,
  \\* @type: Str;
  probe
${copy}
\\* @type: (Bool, Bool, Int) => Int;
Encode(a,b,c) == (IF a THEN 6 ELSE 0) + (IF b THEN 3 ELSE 0) + c + 1
currentCode == Encode(x,y,z)
pairCode == 12 * currentCode + Encode(nextx,nexty,nextz)
Candidates ==
  /\\ nextx \\in BOOLEAN /\\ nexty \\in BOOLEAN /\\ nextz \\in {-1,0,1}
  /\\ probe \\in {${probes}}
Universe == x \\in BOOLEAN /\\ y \\in BOOLEAN /\\ z \\in {-1,0,1}
Init == (Universe \\/ InitialValues) /\\ Candidates
Safety ==
  /\\ Universe
  /\\ Candidates
${laws}
Next == (Advance \\/ UNCHANGED State) /\\ UNCHANGED <<nextx,nexty,nextz,probe>>
====\n`;
};

/** Two full pages and one final record. The expected ordinal is the index,
 * not another computation of page and offset. */
const pages = () =>
  tlaModule("PageSampleData", [
    tlaRecords(
      "Rows",
      { position: "Int" },
      Array.from({ length: 65 }, (_, i) => ({ position: i + 1 })),
    ),
  ]);
const pageModule = `---- MODULE PageSample ----
EXTENDS PageSampleData
VARIABLES
  \\* @type: Int;
  ordinal,
  \\* @type: Str;
  probe
Init == ordinal \\in 1..65 /\\ probe \\in {"Count", "Indices", "Lookup"}
Safety ==
  /\\ Init
  /\\ (probe = "Count" => RowsCount = 65)
  /\\ (probe = "Indices" => RowsIndices = 1..65)
  /\\ (probe = "Lookup" => RowsAt(ordinal).position = ordinal)
Next == UNCHANGED <<ordinal,probe>>
====\n`;

export const examples = [
  { data: finiteSample, entry: relationModule, name: "FiniteSample" },
  { data: symbolicSample, entry: relationModule, name: "SymbolicSample" },
  { data: pages, entry: () => pageModule, name: "PageSample" },
] as const;
