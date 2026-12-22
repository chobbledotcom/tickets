import { join } from "node:path";
import { assert } from "@std/assert";
import { once } from "#fp";
import { projectRoot } from "#scripts/project-root.ts";
import { examples } from "./conformance-cases.ts";
import { prepareVariants, type VariantPlan, variantChecks } from "./jobs.ts";

type Sample = (typeof examples)[number]["name"];
type Fault = readonly [
  probe: string,
  name: string,
  original: string,
  replacement: string,
];

/** Each fault changes one rule, not the independent expectation. */
/* jscpd:ignore-start -- static data, not code */
const faults: Record<Sample, readonly Fault[]> = {
  FiniteSample: [
    ["Domain", "a missing level", "z \\in {-1, 0, 1}", "z \\in {-1, 0}"],
    ["Domain", "an extra level", "z \\in {-1, 0, 1}", "z \\in {-1, 0, 1, 2}"],
    [
      "Law",
      "an inverted prohibition",
      "~(x = TRUE /\\ y = FALSE)",
      "(x = TRUE /\\ y = FALSE)",
    ],
    ["Advance", "a missing action", "Advance == Flip \\/ ", "Advance == "],
    [
      "Flip",
      "a missing frame",
      "x' := TRUE /\\ y' := y",
      "x' := TRUE /\\ (y' := y \\/ y' := ~y)",
    ],
    ["Start", "a missing initial constraint", "z := 0", "(z := 0 \\/ z := 1)"],
  ],
  PageSample: [
    ["Members", "a missing set page", "RowsPart1 \\cup RowsPart2", "RowsPart1"],
    [
      "Lookup",
      "a shifted page offset",
      "((index - 1) % 32) + 1",
      "IF index = 65 THEN 1 ELSE (index % 32) + 1",
    ],
    [
      "Indices",
      "a missing tail index",
      "RowsIndices == 1..65",
      "RowsIndices == 1..64",
    ],
    ["Count", "a wrong table count", "RowsCount == 65", "RowsCount == 64"],
  ],
  SymbolicSample: [
    ["Domain", "an unbounded level", "(z \\in {-1, 0, 1})", "TRUE"],
    [
      "Start",
      "a missing symbolic start",
      "InitialValues == (\\E bound0 \\in {-1, 1}",
      "InitialValues == (\\E bound0 \\in {1}",
    ],
    [
      "Advance",
      "a missing reset",
      "Pick \\/ Reset \\/ Shift",
      "Pick \\/ Shift",
    ],
    [
      "Shift",
      "a changed frame",
      "THEN FALSE ELSE TRUE) ELSE FALSE)) /\\ (y' := y)",
      "THEN FALSE ELSE TRUE) ELSE FALSE)) /\\ (y' := ~y)",
    ],
    ["Increment", "a forgotten failure", "ChecksStillPass(x, y)", "y"],
    [
      "Increment",
      "a swapped branch",
      "IF x THEN (~y) ELSE y",
      "IF x THEN y ELSE (~y)",
    ],
    ["Increment", "a skipped increment", "(z + 1)", "(z + 0)"],
    ["Indexed", "a wrong index", "(bound0 = 2)", "(bound0 = 1)"],
    [
      "Filtered",
      "a wrong projection",
      "{bound1.amount :",
      "{bound1.position :",
    ],
    [
      "Reset",
      "a conjunction instead of a disjunction",
      "(~x) \\/ (z > 0)",
      "(~x) /\\ (z > 0)",
    ],
    ["Reset", "a missing negation", "(~x) \\/ (z > 0)", "x \\/ (z > 0)"],
    ["Reset", "an inclusive lower bound", "(z > 0)", "(z > -1)"],
    [
      "Nested",
      "a universal instead of an existential",
      "\\E bound1",
      "\\A bound1",
    ],
    ["Pick", "disjunction instead of conjunction", "x /\\ y", "x \\/ y"],
    ["Implication", "a reversed implication", "x => y", "y => x"],
    [
      "Nested",
      "an existential instead of a universal",
      "\\A bound0",
      "\\E bound0",
    ],
    [
      "Nested",
      "a captured inner variable",
      "bound0 + bound1",
      "bound0 + bound0",
    ],
    ["Filtered", "an ignored record filter", "bound0.enabled", "TRUE"],
    ["Increment", "a strict upper bound", "z <= 0", "z < 0"],
    ["Step", "a step outside the domain", "z <= 0", "z <= 1"],
  ],
  WordSample: [
    ["Dispatch", "a constant inner domain", "{z, 1}", "{0, 1}"],
    [
      "Dispatch",
      "a wrong number of decisions",
      "DecisionsCount = 2",
      "DecisionsCount = 1",
    ],
    [
      "Match",
      "a missing state filter",
      "{bound0 \\in Decisions : (bound0.mode = x)}",
      "{bound0 \\in Decisions : TRUE}",
    ],
    [
      "Follow",
      "a wrong decision",
      "y' := bound0.enabled",
      "y' := (~bound0.enabled)",
    ],
    [
      "AnyEmpty",
      "a nonempty named set",
      "NoModes == {}",
      'NoModes == {"idle"}',
    ],
    [
      "Ready",
      "a changed word",
      "Ready == ((x = \"State := x'",
      "Ready == ((x = \"State = x'",
    ],
  ],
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
  return source.replace(original, replacement);
};

type Example = (typeof examples)[number];

const plan = (example: Example): VariantPlan => {
  const generated = once(example.data);
  return {
    controls: faults[example.name].map(
      ([probe, name, original, replacement]) => ({
        data: async () => replaceOnce(generated(), original, replacement),
        name,
        ...(probe === "Step"
          ? {
              phase: "step" as const,
              witnesses: [
                [
                  { probe, z: 1 },
                  { probe, z: 2 },
                ],
              ] as const,
            }
          : { phase: "initial" as const, witnesses: [[{ probe }]] as const }),
      }),
    ),
    data: async () => generated(),
    module: example.name,
  };
};

export const conformanceChecks = (work: string) =>
  examples.flatMap((example) => variantChecks(plan(example), work));

export const prepareConformance = async (work: string) => {
  const helper = {
    content: await Deno.readTextFile(
      join(projectRoot, "verification", "ModelRules.tla"),
    ),
    module: "ModelRules",
  };
  for (const example of examples) {
    const module = example.name;
    await prepareVariants(plan(example), work, (data) => [
      helper,
      { content: example.entry(module, data), module },
    ]);
  }
};
