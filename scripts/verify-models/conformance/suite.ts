import { assert } from "@std/assert";
import { join } from "@std/path";
import { once } from "#fp";
import { projectRoot } from "#scripts/project-root.ts";
import {
  prepareVariants,
  type VariantPlan,
  variantChecks,
} from "#scripts/verify-models/runner/jobs.ts";
import type { ControlEvidence } from "#scripts/verify-models/spec.ts";
import { examples } from "./cases.ts";

type Sample = (typeof examples)[number]["name"];
type StepTrace = Extract<
  ControlEvidence,
  { phase: "step" }
>["witnesses"][number];
type Fault = readonly [
  name: string,
  original: string,
  replacement: string,
  trace?: StepTrace,
];

/** Each fault changes one rule, not the independent expectation. */
/* jscpd:ignore-start -- static data, not code */
const faults: Record<Sample, Record<string, readonly Fault[]>> = {
  FiniteSample: {
    Advance: [
      ["a missing action", String.raw`Advance == Flip \/ `, "Advance == "],
    ],
    Domain: [
      [
        "a missing level",
        String.raw`z \in {-1, 0, 1}`,
        String.raw`z \in {-1, 0}`,
      ],
      [
        "an extra level",
        String.raw`z \in {-1, 0, 1}`,
        String.raw`z \in {-1, 0, 1, 2}`,
      ],
    ],
    Flip: [
      [
        "a missing frame",
        String.raw`x' := TRUE /\ y' := y`,
        String.raw`x' := TRUE /\ (y' := y \/ y' := ~y)`,
      ],
    ],
    Law: [
      ["an inverted prohibition", "~(x = TRUE", "(x = TRUE"],
      ["alternative prohibitions", String.raw`) /\ ~(y`, String.raw`) \/ ~(y`],
    ],
    Start: [
      [
        "a missing initial constraint",
        "z := 0",
        String.raw`(z := 0 \/ z := 1)`,
      ],
    ],
    Step: [
      [
        "an unlisted self-loop",
        "Refuse ==",
        String.raw`Refuse ==
  \/ (x = FALSE /\ y = FALSE /\ z = 0 /\ x' := x /\ y' := y /\ z' := z)`,
        [
          { probe: "Advance", x: false, y: false, z: 0 },
          { probe: "Step", x: false, y: false, z: 0 },
        ],
      ],
    ],
  },
  PageSample: {
    Count: [["a wrong table count", "RowsCount == 65", "RowsCount == 64"]],
    Indices: [
      ["a missing tail index", "RowsIndices == 1..65", "RowsIndices == 1..64"],
    ],
    Lookup: [
      [
        "a shifted page offset",
        "((index - 1) % 32) + 1",
        "IF index = 65 THEN 1 ELSE (index % 32) + 1",
      ],
    ],
    Members: [
      ["a missing set page", String.raw`RowsPart1 \cup RowsPart2`, "RowsPart1"],
    ],
  },
  SymbolicSample: {
    Advance: [
      ["a missing reset", String.raw`Pick \/ Reset \/ `, String.raw`Pick \/ `],
    ],
    Allowed: [
      [
        "a partial record match",
        String.raw`x) /\ (bound0.y`,
        String.raw`x) \/ (bound0.y`,
      ],
      ["an inverted inequality", "(~(bound0.z = z))", "(bound0.z = z)"],
      [
        "a missing boolean",
        String.raw`x \in {TRUE, FALSE}`,
        String.raw`x \in {TRUE}`,
      ],
    ],
    Domain: [["an unbounded level", String.raw`(z \in {-1, 0, 1})`, "TRUE"]],
    Filtered: [
      ["a wrong projection", "{bound1.amount :", "{bound1.position :"],
      ["an ignored record filter", "bound0.enabled", "TRUE"],
    ],
    Implication: [["a reversed implication", "x => y", "y => x"]],
    Increment: [
      ["a forgotten failure", "ChecksStillPass(x, y)", "y"],
      ["a swapped branch", "IF x THEN (~y) ELSE y", "IF x THEN y ELSE (~y)"],
      ["a skipped increment", "(z + 1)", "(z + 0)"],
      ["a strict upper bound", "z <= 0", "z < 0"],
    ],
    Indexed: [["a wrong index", "(bound0 = 2)", "(bound0 = 1)"]],
    Nested: [
      [
        "a universal instead of an existential",
        String.raw`\E bound1 \in {-1, 0, 1}`,
        String.raw`\A bound1 \in {-1, 0, 1}`,
      ],
      [
        "an existential instead of a universal",
        String.raw`\A bound0 \in {-1, 0, 1}`,
        String.raw`\E bound0 \in {-1, 0, 1}`,
      ],
      ["a captured inner variable", "bound0 + bound1", "bound0 + bound0"],
    ],
    Pick: [
      [
        "disjunction instead of conjunction",
        String.raw`x /\ y`,
        String.raw`x \/ y`,
      ],
    ],
    Reset: [
      [
        "a conjunction instead of a disjunction",
        String.raw`(~x) \/ `,
        String.raw`(~x) /\ `,
      ],
      ["a missing negation", String.raw`(~x) \/ `, String.raw`x \/ `],
      ["an inclusive lower bound", "(z > 0)", "(z > -1)"],
    ],
    ScopedFilter: [
      ["a captured filter", "bound1 = bound0))}", "bound1 = bound1))}"],
      ["a captured projection", "bound2 + bound0", "bound2 + bound2"],
    ],
    ScopedIndex: [
      ["a captured index", "EntriesAt(bound1)", "EntriesAt(bound0)"],
    ],
    Shift: [
      [
        "a changed frame",
        String.raw`THEN FALSE ELSE TRUE) ELSE FALSE)) /\ (y' := y)`,
        String.raw`THEN FALSE ELSE TRUE) ELSE FALSE)) /\ (y' := ~y)`,
      ],
    ],
    Start: [
      [
        "a missing symbolic start",
        String.raw`InitialValues == (\E bound0 \in {-1, 1}`,
        String.raw`InitialValues == (\E bound0 \in {1}`,
      ],
    ],
    Step: [
      [
        "a step outside the domain",
        "z <= 0",
        "z <= 1",
        [
          { probe: "Advance", z: 1 },
          { probe: "Step", z: 2 },
        ],
      ],
    ],
  },
  WordSample: {
    AnyEmpty: [
      ["a nonempty named set", "NoModes == {}", 'NoModes == {"idle"}'],
    ],
    Dispatch: [
      ["a constant inner domain", "{z, 1}", "{0, 1}"],
      [
        "a wrong number of decisions",
        "DecisionsCount = 2",
        "DecisionsCount = 1",
      ],
    ],
    Domain: [["an unknown word", String.raw`(x \in Modes)`, "TRUE"]],
    Follow: [
      ["a wrong decision", "y' := bound0.enabled", "y' := (~bound0.enabled)"],
    ],
    Match: [
      [
        "a missing state filter",
        String.raw`{bound0 \in Decisions : (bound0.mode = x)}`,
        String.raw`{bound0 \in Decisions : TRUE}`,
      ],
    ],
    NoMatch: [["a false match", "bound0.score = 0", "bound0.score = -1"]],
    Ready: [
      [
        "a changed word",
        `Ready == ((x = "State := x'`,
        `Ready == ((x = "State = x'`,
      ],
    ],
    UnequalInputs: [
      [
        "one matching row instead of all",
        String.raw`\A bound0 \in Pairs9_Decisions_Different`,
        String.raw`\E bound0 \in Pairs9_Decisions_Different`,
      ],
    ],
  },
};
/* jscpd:ignore-end */

export const replaceOnce = (
  source: string,
  original: string,
  replacement: string,
): string => {
  const pos = source.indexOf(original);
  assert(
    pos >= 0 &&
      pos === source.lastIndexOf(original) &&
      original !== replacement,
    `The fault must change ${original} exactly once.`,
  );
  return (
    source.slice(0, pos) + replacement + source.slice(pos + original.length)
  );
};

const evidence = (
  probe: string,
  name: string,
  trace?: StepTrace,
): ControlEvidence => {
  if (trace) return { name, phase: "step", witnesses: [trace] };
  // Allowed applies both to the current state and to the candidate.
  return {
    name,
    phase: "initial",
    witnesses:
      probe === "Allowed"
        ? [[{ probe: "Law" }], [{ probe: "Domain" }]]
        : [[{ probe }]],
  };
};

const plans = examples.map((example) => {
  const { name: module, data, entry } = example;
  const generated = once(data);
  const plan: VariantPlan = {
    controls: [
      ...Object.entries(faults[module]).flatMap(([probe, group]) =>
        group.map(([name, original, replacement, trace]) => ({
          ...evidence(probe, name, trace),
          data: async () => replaceOnce(generated(), original, replacement),
        })),
      ),
      ...("languageFaults" in example ? example.languageFaults : []),
    ],
    data: async () => generated(),
    module,
  };
  return { entry, plan };
});

export const conformanceChecks = (work: string) =>
  plans.flatMap(({ plan }) => variantChecks(plan, work));

export const prepareConformance = async (work: string) => {
  const helper = {
    content: await Deno.readTextFile(
      join(projectRoot, "verification", "ModelRules.tla"),
    ),
    module: "ModelRules",
  };
  for (const { plan, entry } of plans) {
    const { module } = plan;
    await prepareVariants(plan, work, (data) => [
      helper,
      { content: entry(module, data), module },
    ]);
  }
};
