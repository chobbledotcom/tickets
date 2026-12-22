import {
  bits,
  levels,
  type Relation,
  relationModule,
} from "./conformance-oracle.ts";
import { tlaModule, tlaRecords, tlaSet } from "./data.ts";
import { finiteData } from "./finite.ts";
import {
  add,
  and,
  type Columns,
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
  names,
  not,
  or,
  select,
  some,
  stillPass,
  values,
} from "./symbolic.ts";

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

const inBounds = ({ y, z }: Columns<{ y: "Bool"; z: "Int" }>) =>
  and(inSet(y, values(...bits)), inSet(z, values(...levels)));

const enabled = { enabled: "Bool" } as const;

const symbolicSample = () => {
  const m = machine({ x: "Bool", y: "Bool", z: "Int" });
  const { x, y, z } = m.state;
  const signs = values(-1, 1);
  const offsets = values(...levels);
  const schema = { amount: "Int", ...enabled, position: "Int" } as const;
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
      safety: and(inSet(x, values(...bits)), inBounds(m.state), implies(y, x)),
      start: choose(signs, (n) => m.start({ x: false, y: false, z: n })),
    }),
  ]);
};

const words = {
  AllEmpty: (s) => [s],
  AnyEmpty: () => [],
  ChooseEmpty: () => [],
  Dispatch: (s) =>
    bits.flatMap((x) =>
      (s.z === 1 ? [1] : [s.z, 1]).map((z) => ({ ...s, x, z })),
    ),
  Follow: (s) => [{ ...s, y: s.x, z: s.x ? 1 : -1 }],
  Match: (s) => (s.z === (s.x ? 1 : -1) ? [s] : []),
  NoMatch: () => [],
  Ready: (s) => (s.x ? [s] : []),
} satisfies Record<string, Relation>;

const wordSample = () => {
  const m = machine({ x: "Str", y: "Bool", z: "Int" });
  const { x, z } = m.state;
  const ready = `State := x' "ready"`;
  const modes = names("Modes");
  const schema = { ...enabled, mode: "Str", score: "Int" } as const;
  const rows = facts("Decisions", schema);
  const empty = facts("Vacant", schema);
  const matching = matchingValues(
    rows,
    (row) => eq(row.mode, x),
    (row) => row.score,
  );
  const absent = matchingValues(
    rows,
    (row) => eq(row.score, 0),
    (row) => row.score,
  );
  return tlaModule("WordSampleData", [
    tlaSet("Modes", ["idle", ready]),
    tlaSet("NoModes", []),
    tlaRecords("Vacant", schema, []),
    tlaRecords("Decisions", schema, [
      { enabled: false, mode: "idle", score: -1 },
      { enabled: true, mode: ready, score: 1 },
    ]),
    ...m.rules({
      actions: {
        AllEmpty: m.step(
          every(empty, (row) => row.enabled),
          {},
        ),
        AnyEmpty: m.step(
          some(names("NoModes"), (word) => eq(word, x)),
          {},
        ),
        ChooseEmpty: choose(empty, (row) => m.step(row.enabled, {})),
        Dispatch: choose(modes, (word) =>
          choose(values(z, 1), (score) =>
            m.step(eq(rows.count, 2), { x: word, z: score }),
          ),
        ),
        Follow: choose(rows, (row) =>
          m.step(eq(row.mode, x), { y: row.enabled, z: row.score }),
        ),
        Match: m.step(inSet(z, matching), {}),
        NoMatch: m.step(inSet(z, absent), {}),
        Ready: m.step(eq(x, ready), {}),
      },
      safety: and(inSet(x, modes), inBounds(m.state)),
      start: m.start({ x: "idle", y: false, z: 0 }),
    }),
  ]);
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
Init == ordinal \\in 1..65 /\\ probe \\in {"Count", "Indices", "Lookup", "Members"}
Safety ==
  /\\ Init
  /\\ (probe = "Count" => RowsCount = 65)
  /\\ (probe = "Indices" => RowsIndices = 1..65)
  /\\ (probe = "Lookup" => RowsAt(ordinal).position = ordinal)
  /\\ (probe = "Members" => ([position |-> ordinal] \\in Rows /\\ (\\A r \\in Rows : r.position \\in 1..65)))
Next == UNCHANGED <<ordinal,probe>>
====\n`;

const example = <Name extends string>(
  name: Name,
  data: () => string,
  actions: Record<string, Relation>,
  safe: Parameters<typeof relationModule>[0]["safe"],
  startingLevel = 0,
) => ({
  data,
  entry: relationModule({
    actions,
    initial: (s) => !s.x && !s.y && Math.abs(s.z) === startingLevel,
    safe,
  }),
  name,
});

export const examples = [
  example("FiniteSample", finiteSample, finite, (s) => !s.x || s.y),
  example("SymbolicSample", symbolicSample, symbols, (s) => !s.y || s.x, 1),
  example("WordSample", wordSample, words, () => true),
  { data: pages, entry: () => pageModule, name: "PageSample" },
] as const;
