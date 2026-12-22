import { range } from "#fp";
import {
  bits,
  levels,
  relationModule,
  type State,
} from "./conformance-oracle.ts";
import { tlaModule, tlaRecords, tlaSet } from "./data.ts";
import { finiteData } from "./finite.ts";
import {
  add,
  and,
  booleans,
  choose,
  eq,
  every,
  facts,
  gt,
  implies,
  inSet,
  lte,
  machine,
  matches,
  matchingValues,
  names,
  neq,
  not,
  or,
  select,
  some,
  stillPass,
  values,
} from "./symbolic.ts";

const atLowestLevel = (s: State) => (s.z === -1 ? [s] : []);
const zero = (s: State) => !s.x && !s.y && s.z === 0;
const levelsFor = (s: State, choices: readonly number[]) =>
  choices.map((z) => ({ ...s, z }));

const finite = relationModule({
  actions: {
    Flip: (s) => (s.x ? [] : [{ ...s, x: true }]),
    Refuse: atLowestLevel,
    SelectLevel: (s) => (s.y ? levelsFor(s, [0, 1]) : []),
  },
  domain: "InDomain",
  initial: zero,
  safe: (s) => (!s.x || s.y) && (!s.y || s.z !== -1),
});

const finiteSample = () =>
  finiteData("FiniteSample", {
    actions: {
      Flip: [{ when: { x: false }, write: { x: true } }],
      Refuse: [{ when: { z: -1 }, write: {} }],
      SelectLevel: [0, 1].map((z) => ({ when: { y: true }, write: { z } })),
    },
    domains: { x: bits, y: bits, z: levels },
    forbidden: [
      { x: true, y: false },
      { y: true, z: -1 },
    ],
    initial: { x: false, y: false, z: 0 },
  });

const symbols = relationModule({
  actions: {
    Filtered: atLowestLevel,
    Implication: (s) => (s.x && !s.y ? [] : [s]),
    Increment: (s) =>
      s.z === 1 ? [] : [{ x: s.x && s.y, y: s.x !== s.y, z: s.z + 1 }],
    Indexed: (s) => (s.z === 0 ? [] : [{ ...s, x: s.z === 1 }]),
    Nested: (s) => (s.z === 0 ? [s] : []),
    Pick: (s) => (s.x && s.y ? levelsFor(s, [-1, 1]) : []),
    Reset: (s) => (s.x && s.z <= 0 ? [] : [{ ...s, y: !s.y, z: 0 }]),
    ScopedFilter: (s) =>
      (s.z === 0 ? bits : [s.z === 1]).map((x) => ({ ...s, x })),
    ScopedIndex: (s) => [
      { ...s, x: true, z: 1 },
      { ...s, x: false, z: -1 },
    ],
    Shift: (s) => (s.z < 0 ? [] : [{ ...s, x: s.x && !s.y, z: s.z - 1 }]),
  },
  domain: "Allowed",
  initial: (s) => !s.x && !s.y && Math.abs(s.z) === 1,
  safe: (s) => (!s.y || s.x) && (!s.x || s.y || s.z === 1),
});

const enabled = { enabled: "Bool" } as const;

const symbolicSample = () => {
  const fields = { x: "Bool", y: "Bool", z: "Int" } as const;
  const m = machine(fields);
  const limits = facts("Limits", fields);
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
    tlaRecords("Limits", fields, [{ x: true, y: false, z: 1 }]),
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
        ScopedFilter: choose(signs, (sign) => {
          const sums = matchingValues(
            offsets,
            (offset) => neq(offset, sign),
            (offset) => add(offset, sign),
          );
          return m.step(inSet(z, sums), { x: eq(sign, 1) });
        }),
        ScopedIndex: choose(values(1, 2), (skip) =>
          entries.indexed((row, index) =>
            m.step(neq(index, skip), { x: eq(skip, 1), z: row.amount }),
          ),
        ),
        Shift: choose(values(-1), (offset) =>
          m.step(gt(z, -1), {
            x: select(x, select(y, false, true), false),
            z: add(z, offset),
          }),
        ),
      },
      safety: and(
        m.domains({ x: booleans, y: booleans, z: offsets }),
        implies(y, x),
        every(limits, (row) => not(and(matches(row, { x, y }), neq(row.z, z)))),
      ),
      start: choose(signs, (n) => m.start({ x: false, y: false, z: n })),
    }),
  ]);
};

const labels = ["idle", `State := x' "ready"`] as const;
const words = relationModule({
  actions: {
    AllEmpty: (s) => [s],
    AnyEmpty: () => [],
    ChooseEmpty: () => [],
    Dispatch: (s) => bits.flatMap((x) => [s.z, 1].map((z) => ({ ...s, x, z }))),
    Follow: (s) => [{ ...s, y: s.x, z: s.x ? 1 : -1 }],
    Match: (s) => (s.z === (s.x ? 1 : -1) ? [s] : []),
    NoMatch: () => [],
    Ready: (s) => (s.x ? [s] : []),
  },
  domain: "Allowed",
  initial: zero,
  safe: () => true,
  words: labels,
});

const wordSample = () => {
  const m = machine({ x: "Str", y: "Bool", z: "Int" });
  const { x, z } = m.state;
  const [idle, ready] = labels;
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
    tlaSet("Modes", labels),
    tlaSet("NoModes", []),
    tlaRecords("Vacant", schema, []),
    tlaRecords("Decisions", schema, [
      { enabled: false, mode: idle, score: -1 },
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
      safety: m.domains({ x: modes, y: booleans, z: values(...levels) }),
      start: m.start({ x: idle, y: false, z: 0 }),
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
      range(1, 66).map((position) => ({ position })),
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

export const examples = [
  { data: finiteSample, entry: finite, name: "FiniteSample" },
  { data: symbolicSample, entry: symbols, name: "SymbolicSample" },
  { data: wordSample, entry: words, name: "WordSample" },
  { data: pages, entry: () => pageModule, name: "PageSample" },
] as const;
