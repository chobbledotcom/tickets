import { isDeepStrictEqual } from "node:util";
import { formatFinding } from "#scripts/check-report.ts";
import type { TlaDefinition, TlaModule } from "#scripts/model-guides/tla.ts";
import type { CodeAnchor, ModelGuide } from "#scripts/model-guides/types.ts";
import {
  faultPlan,
  heading,
  type ModelText,
} from "#scripts/verify-models/language.ts";
import type { VerificationModule } from "#scripts/verify-models/spec.ts";
import { errorMessage } from "#shared/error-message.ts";

/** One model and the rules that its guide may name. */
export type ModuleRun = {
  readonly declaration: VerificationModule;
  readonly index: ReadonlyMap<string, TlaDefinition>;
  readonly module: TlaModule;
};

export const issue = (
  where: string,
  rule: string,
  problem: string,
  fix: string,
): string => formatFinding(where, { fix, problem, rule });

export const sourceKey = (anchor: CodeAnchor): string =>
  `${anchor.path}#${anchor.symbol}#${anchor.detail ?? ""}`;

const empty = (value: string, field: string): string | undefined =>
  value.trim() === "" ? `The guide has an empty ${field}.` : undefined;

const fieldIssue = (where: string, problem: string, fix: string): string =>
  issue(where, "guide-field", problem, fix);

const issueIf = (
  condition: boolean,
  where: string,
  problem: string,
  fix: string,
): string[] => (condition ? [fieldIssue(where, problem, fix)] : []);

const textProblem = (where: string, problem: string | undefined): string[] =>
  problem === undefined ? [] : [fieldIssue(where, problem, "Write the text.")];

const textFieldIssues = (
  where: string,
  fields: readonly (readonly [string, string])[],
): string[] =>
  fields.flatMap(([field, value]) => textProblem(where, empty(value, field)));

export const fieldIssues = (guide: ModelGuide): string[] => {
  const where = `guide ${guide.module}`;
  return [
    ...textFieldIssues(where, [
      ["title", guide.title],
      ["claim", guide.claim],
      ["bad outcome", guide.badOutcome],
    ]),
    ...(guide.specification === undefined
      ? textProblem(where, empty(guide.safety, "safety claim"))
      : []),
    ...issueIf(
      guide.cast.length === 0,
      where,
      "The guide has no cast.",
      "Explain the domain words before the steps.",
    ),
    ...guide.cast.flatMap((entry, index) => [
      ...textProblem(
        where,
        empty(entry.term, "cast term") ?? empty(entry.meaning, "cast meaning"),
      ),
      ...issueIf(
        guide.cast.findIndex((other) => other.term === entry.term) < index,
        where,
        `The cast repeats ${entry.term}.`,
        "Keep one entry for each word.",
      ),
    ]),
    ...issueIf(
      guide.limits.length === 0,
      where,
      "The guide has no limits.",
      "State what the model does not prove.",
    ),
  ];
};

type GuideStep = ModelGuide["steps"][number];

const stepFieldIssues = (
  label: string,
  step: GuideStep,
  isModel: boolean,
): string[] => [
  ...textFieldIssues(label, [
    ["title", step.title],
    ["what", step.what],
  ]),
  ...issueIf(
    step.rules.length === 0,
    label,
    "The step names no model rule.",
    "Name the rule or rules that decide the step.",
  ),
  ...issueIf(
    isModel && step.code.length === 0,
    label,
    "The step names no production code.",
    "Name the declaration that supplies or writes this step's facts.",
  ),
  ...(step.values ?? []).flatMap((value) =>
    textProblem(
      label,
      empty(value.name, "value name") ?? empty(value.value, "value"),
    ),
  ),
];

export const stepIssues = (guide: ModelGuide, isModel: boolean): string[] => {
  const where = `guide ${guide.module}`;
  const countIssues =
    guide.steps.length < (isModel ? 3 : 2)
      ? [
          issue(
            where,
            "guide-steps",
            "The guide has too few steps.",
            "Walk the model from its start state to its safety claim.",
          ),
        ]
      : [];
  return [
    ...countIssues,
    ...guide.steps.flatMap((step, index) =>
      stepFieldIssues(`${where} step ${index + 1}`, step, isModel),
    ),
  ];
};

/** Scope notes have no executable rule or control to demonstrate. */
export const sectionIndex = (text: ModelText | undefined) =>
  new Map(
    text?.sections
      .filter(({ kind }) => kind !== "Assume" && kind !== "Outside")
      .map((section) => [heading(section), section] as const),
  );

const specificationIssues = (
  guide: ModelGuide,
  declaration: VerificationModule,
): string[] => {
  const where = `guide ${guide.module}`;
  const text = guide.specification;
  const registered =
    declaration.kind === "model" ? declaration.text : undefined;
  if (!isDeepStrictEqual(text, registered)) {
    return [
      issue(
        where,
        "guide-specification",
        "The guide does not match the registered English model.",
        "Use the registered specification for this walkthrough.",
      ),
    ];
  }
  if (declaration.kind === "model" && text !== undefined) {
    try {
      faultPlan(text, declaration.controls);
    } catch (error) {
      return [
        issue(
          where,
          "guide-fault",
          errorMessage(error),
          "Match every fault to its control and phase.",
        ),
      ];
    }
  }
  return [];
};

export const ruleIssues = (guide: ModelGuide, run: ModuleRun): string[] => {
  const where = `guide ${guide.module}`;
  const sections = sectionIndex(guide.specification);
  const covered = new Set(guide.steps.flatMap((step) => step.rules));
  const missing = [...run.module.definitions.keys(), ...sections.keys()]
    .filter((name) => !covered.has(name))
    .map((name) =>
      issue(
        where,
        "guide-coverage",
        `The model rule ${name} has no step.`,
        "Add the rule to a step, or remove the rule from the model.",
      ),
    );
  const unknown = [...covered]
    .filter((name) => !run.index.has(name) && !sections.has(name))
    .map((name) =>
      issue(
        where,
        "guide-anchor",
        `The guide names a rule that the model does not define: ${name}.`,
        "Use an exact English heading or a top-level TLA rule name.",
      ),
    );
  return [
    ...specificationIssues(guide, run.declaration),
    ...missing,
    ...unknown,
  ];
};

export const sourceIssues = (guide: ModelGuide, run: ModuleRun): string[] => {
  if (run.declaration.kind !== "model") return [];
  const where = `guide ${guide.module}`;
  const anchors = guide.steps.flatMap((step) => step.code);
  const missing = anchors.some((anchor) => anchor.path.startsWith("src/"))
    ? []
    : [
        issue(
          where,
          "guide-source",
          "The guide names no production source file.",
          "Map at least one step to a declaration under src/.",
        ),
      ];
  const contexts = anchors
    .filter((anchor) => !run.declaration.context.includes(anchor.path))
    .map((anchor) =>
      issue(
        where,
        "guide-source-context",
        `${anchor.path} is not review context for ${guide.module}.`,
        "Name the file in the registry context for this model.",
      ),
    );
  return [...missing, ...contexts];
};
