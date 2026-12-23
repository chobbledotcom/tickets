import { identity } from "#fp";
import { finiteData } from "#scripts/verify-models/compiler/finite.ts";
import {
  bindModel,
  distinct,
  faultPlan,
  parseModel,
  phrase,
  section,
} from "#scripts/verify-models/compiler/language.ts";
import type { ModelControl } from "#scripts/verify-models/spec.ts";

/** The independent table in conformance-cases.ts does not read these words. */
const example = `Model: FiniteSample
Assume: Two switches and one level.
Outside: Physical switch behaviour.
Domain: Panel
  The levels are low, middle and high
Initially: Standby
  Both switches are off at the middle level
Action: Flip
  Change the first switch from off to on
Action: Refuse
  Keep the state at the low level
Action: Select
  When the second switch is on choose middle or high
Invariant: Interlocks
  Forbid the first switch on with the second off
  Forbid the second switch on at the low level
Fault: a different first level in English
  Reject the initial state`;

const levels = { high: 1, low: -1, middle: 0 } as const;
const bits = { off: false, on: true } as const;
const grammar = {
  bans: section("Invariant", "Interlocks", {
    level: phrase("Forbid the second switch {y} at the {z} level", {
      y: bits,
      z: levels,
    }),
    switches: phrase("Forbid the first switch {x} with the second {y}", {
      x: bits,
      y: bits,
    }),
  }),
  flip: section("Action", "Flip", {
    set: phrase("Change the first switch from {before} to {after}", {
      after: bits,
      before: bits,
    }),
  }),
  panel: section("Domain", "Panel", {
    levels: phrase("The levels are {a}, {b} and {c}", {
      a: levels,
      b: levels,
      c: levels,
    }),
  }),
  refuse: section("Action", "Refuse", {
    keep: phrase("Keep the state at the {level} level", { level: levels }),
  }),
  select: section("Action", "Select", {
    choices: phrase("When the second switch is {bit} choose {a} or {b}", {
      a: levels,
      b: levels,
      bit: bits,
    }),
  }),
  start: section("Initially", "Standby", {
    state: phrase("Both switches are {bit} at the {level} level", {
      bit: bits,
      level: levels,
    }),
  }),
};

const panel = (source: string) => parseModel("FiniteSample", source);
export const finiteSample = (edit: (source: string) => string = identity) => {
  const rules = bindModel(panel(edit(example)), grammar);
  const domain = Object.values(rules.panel.levels);
  distinct("Panel levels", domain);
  const { bit, level } = rules.start.state;
  const { before, after } = rules.flip.set;
  const { choices } = rules.select;
  const selected = [choices.a, choices.b];
  distinct("Level choices", selected);
  const switches = Object.values(bits);
  return finiteData("FiniteSample", {
    actions: {
      Flip: [{ when: { x: before }, write: { x: after } }],
      Refuse: [{ when: { z: rules.refuse.keep.level }, write: {} }],
      SelectLevel: selected.map((z) => ({
        when: { y: choices.bit },
        write: { z },
      })),
    },
    domains: { x: switches, y: switches, z: domain },
    forbidden: [rules.bans.switches, rules.bans.level],
    initial: { x: bit, y: bit, z: level },
  });
};

export const languageFaults = faultPlan<ModelControl>(panel(example), [
  {
    data: async () =>
      finiteSample((source) =>
        source.replace("at the middle level", "at the high level"),
      ),
    name: "a different first level in English",
    phase: "initial",
    witnesses: [
      [{ probe: "Start", x: false, y: false, z: 0 }],
      [{ probe: "Start", x: false, y: false, z: 1 }],
    ],
  },
]);
