import { join } from "node:path";
import { assert } from "@std/assert";
import { projectRoot } from "#scripts/project-root.ts";
import { examples } from "./conformance-cases.ts";
import { type ModelCheck, writeVariant } from "./jobs.ts";

type Sample = (typeof examples)[number]["name"];
type Fault = readonly [
  probe: string,
  name: string,
  original: string,
  replacement: string,
];

/** Alter one actual emitter result. A lost constraint permits every value of
 * that field, so the mutant remains a well-formed Apalache assignment. */
const faults: Record<Sample, readonly Fault[]> = {
  FiniteSample: [
    ["Advance", "a missing action", "Advance == Flip \\/ ", "Advance == "],
    [
      "Flip",
      "a missing frame",
      "x' := TRUE /\\ y' := y",
      "x' := TRUE /\\ y' \\in BOOLEAN",
    ],
    ["Start", "a missing initial constraint", "z := 0", "z \\in {-1,0,1}"],
  ],
  PageSample: [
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
  ],
};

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

type Trial = { check: ModelCheck; fault?: Fault };
const trials = (work: string, module: Sample): Trial[] => {
  const root = join(work, module);
  const clean = (["initial", "step"] as const).map(
    (phase) =>
      ({
        check: { directory: join(root, phase), kind: "proof", module, phase },
      }) as const,
  );
  const controls = faults[module].map((fault, index): Trial => {
    const [probe, name] = fault;
    return {
      check: {
        directory: join(root, `fault-${index + 1}`),
        kind: "control",
        module,
        name,
        phase: "initial",
        witnesses: [[{ probe }]],
      },
      fault,
    };
  });
  return [...clean, ...controls];
};

export const conformanceChecks = (work: string): ModelCheck[] =>
  examples.flatMap(({ name }) => trials(work, name).map(({ check }) => check));

export const prepareConformance = async (work: string) => {
  const helper = {
    content: await Deno.readTextFile(
      join(projectRoot, "verification", "ModelRules.tla"),
    ),
    module: "ModelRules",
  };
  for (const example of examples) {
    const module = example.name;
    const generated = example.data();
    for (const { check, fault } of trials(work, module)) {
      const data = fault
        ? replaceOnce(generated, fault[2], fault[3])
        : generated;
      const content = example.entry(module, data);
      await writeVariant(
        [helper, { content, module }],
        check.directory,
        module,
        data,
      );
    }
  }
};
