import { createHash } from "node:crypto";
import { escapeHtml } from "#jsx/escape-html.ts";
import type { SourceDefinition } from "#scripts/model-guides/source.ts";
import type { TlaDefinition, TlaModule } from "#scripts/model-guides/tla.ts";
import type { CodeAnchor, ModelGuide } from "#scripts/model-guides/types.ts";
import { sectionIndex } from "#scripts/model-guides/validate.ts";
import type { ModelText } from "#scripts/verify-models/compiler/language.ts";

/** Everything that a renderer needs, already read from the repository. */
export type GuideSources = {
  readonly model: TlaModule;
  readonly definition: (name: string) => TlaDefinition | undefined;
  readonly source: (anchor: CodeAnchor) => SourceDefinition;
};

const fingerprint = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

/** A fence that the code inside cannot close. */
export const codeFence = (text: string): string => {
  const runs = [...text.matchAll(/(?:^|\n)(`{3,})/g)].map(
    (match) => match[1]!.length,
  );
  return "`".repeat(Math.max(3, ...runs.map((run) => run + 1)));
};

const cell = (text: string): string =>
  text.replace(/[\n|]/g, (character) => (character === "\n" ? " " : "\\|"));

const sourceLink = (path: string, line: number): string =>
  `../../${path}#L${String(line)}`;

const ruleSection = (
  name: string,
  definition: TlaDefinition,
  module: string,
): string => {
  const fence = codeFence(definition.text);
  return [
    `**Model rule: [\`${name}\`](${sourceLink(`verification/${module}.tla`, definition.line)})**`,
    "",
    `${fence}tla`,
    definition.text,
    fence,
  ].join("\n");
};

const codeSection = (definition: SourceDefinition): string => {
  const fence = codeFence(definition.signature);
  const label = definition.path.startsWith("src/")
    ? "Production code"
    : "Model code";
  return [
    `**${label}: [\`${definition.path}#${definition.symbol}\`](${sourceLink(definition.path, definition.line)})**`,
    "",
    `${fence}ts`,
    definition.signature,
    fence,
    "",
    `Source fingerprint: \`sha256:${fingerprint(definition.text)}\``,
  ].join("\n");
};

const stepSection = (
  step: ModelGuide["steps"][number],
  number: number,
): string => {
  const valueLines =
    step.values !== undefined && step.values.length > 0
      ? [
          "",
          "| Value | This step |",
          "| --- | --- |",
          ...step.values.map(
            (value) => `| \`${cell(value.name)}\` | ${cell(value.value)} |`,
          ),
        ]
      : [];
  return [
    `### Step ${number}: ${step.title}`,
    "",
    step.what,
    ...valueLines,
  ].join("\n");
};

const NOTATION_ROWS = [
  "| Symbol | Meaning |",
  "| --- | --- |",
  "| `==` | This line defines a rule. It does not assign a value. |",
  "| `x'` | The value of `x` after the step. |",
  "| `/\\` | Both conditions must hold. |",
  "| `\\/` | One of the conditions must hold. |",
  "| `\\A` | Every supplied value must satisfy the rule. |",
  "| `\\E` | At least one supplied value must satisfy the rule. |",
  "| `\\in` | The value belongs to the set. |",
  "| `=>` | If the left condition holds, the right condition must hold. |",
] as const;

const MODEL_GUIDE_NOTE = [
  "Read [the model verification guide](../model-verification.md) for the",
  "method and its limits.",
] as const;

/** Character references stay literal in link labels, lists and HTML. */
const modelText = (text: string): string =>
  escapeHtml(text).replace(
    /[\\`*_[\](){}~!#|+:@\r\n]|^-|(?<=www)\.|(?<=^\d+)\./gi,
    (character) => `&#${character.charCodeAt(0)};`,
  );

const sectionLink = (
  module: string,
  { kind, title, line }: ModelText["sections"][number],
) =>
  `[${kind}: ${modelText(title)}](${sourceLink(`verification/${module}.model`, line)})`;

const stepLines = (
  guide: ModelGuide,
  sources: GuideSources,
  sections: ReadonlyMap<string, ModelText["sections"][number]>,
  step: ModelGuide["steps"][number],
  index: number,
): string[] => [
  stepSection(step, index + 1),
  "",
  ...step.rules.flatMap((name) => {
    const section = sections.get(name);
    if (section) return [`- ${sectionLink(guide.module, section)}`, ""];
    const definition = sources.definition(name);
    if (definition === undefined) {
      throw new Error(`${guide.module} has no rule named ${name}.`);
    }
    return [ruleSection(name, definition, sources.model.module), ""];
  }),
  ...step.code.flatMap((anchor) => [codeSection(sources.source(anchor)), ""]),
];

const ruleBlocks = (
  model: ModelText,
  ...kinds: ModelText["sections"][number]["kind"][]
) =>
  model.sections
    .filter((s) => kinds.includes(s.kind))
    .flatMap((section) => [
      `### ${sectionLink(model.module, section)}`,
      "",
      ...section.lines.map(({ text }) => `- ${modelText(text)}`),
      "",
    ]);

const executable = (model: ModelText): string[] => [
  "## The executable model",
  "",
  "These assumptions and exclusions describe the scope. They do not filter the states.",
  "",
  ...model.sections
    .filter((s) => s.kind === "Assume" || s.kind === "Outside")
    .map(({ kind, title }) => `- **${kind}:** ${modelText(title)}`),
  "",
  ...(model.sections.some((section) => section.kind === "Law")
    ? [
        "A law checks the result of an action. It does not apply to every state.",
        "",
      ]
    : []),
  ...ruleBlocks(model, "Domain", "Initially", "Action", "Law"),
];

const faults = (model: ModelText): string[] => [
  "## Faults the checker must detect",
  "",
  "Each fault needs a counterexample with the expected values. A checker error does not count.",
  "",
  ...model.sections
    .filter((s) => s.kind === "Fault")
    .map(
      (section) =>
        `- ${sectionLink(model.module, section)}: ${modelText(section.lines[0]!.text)}.`,
    ),
  "",
];

const safetyClaim = (model: ModelText): string[] => [
  "The model checks two things:",
  "",
  "- The first state satisfies the claim.",
  "- Every allowed step from a state that satisfies the claim keeps it.",
  "",
  "Together, these checks cover every finite run of the model.",
  "",
  ...ruleBlocks(model, "Invariant"),
];

export const renderPage = (
  guide: ModelGuide,
  sources: GuideSources,
): string => {
  const model = guide.specification;
  const sections = sectionIndex(model);
  return [
    `# ${guide.title}`,
    "",
    model
      ? `[Read the English model](../../verification/${guide.module}.model) · [TLA+ entry point](../../verification/${guide.module}.tla)`
      : `[Read the model](../../verification/${guide.module}.tla).`,
    "",
    guide.claim,
    "",
    "## The bad outcome it rules out",
    "",
    guide.badOutcome,
    "",
    "## The cast",
    "",
    "| Word | Meaning |",
    "| --- | --- |",
    ...guide.cast.map(
      (entry) => `| **${cell(entry.term)}** | ${cell(entry.meaning)} |`,
    ),
    "",
    ...(model ? executable(model) : []),
    "## The safety claim",
    "",
    ...(model ? safetyClaim(model) : [guide.safety, ""]),
    ...(model ? faults(model) : []),
    "## What this model does not prove",
    "",
    ...guide.limits.map((limit) => `- ${limit}`),
    "",
    "## The walkthrough",
    "",
    ...guide.steps.flatMap((step, index) =>
      stepLines(guide, sources, sections, step, index),
    ),
    "## How to read the model text",
    "",
    ...NOTATION_ROWS,
    "",
    ...MODEL_GUIDE_NOTE,
    "",
  ].join("\n");
};

/* jscpd:ignore-start -- static data, not code */
const INDEX_HEAD = [
  "# Model walkthroughs",
  "",
  "These pages explain each maintained safety model in everyday words.",
  "Each page maps the model rules to the TypeScript code that supplies or",
  "writes the facts.",
  "",
  "The pages combine the `.model` files in `verification/` with examples from `scripts/model-guides/guides/`.",
  "Do not edit them by hand.",
  "",
  "## What keeps the pages honest",
  "",
  "The generator reads every rule and every production declaration that a guide",
  "names. It uses the current model and source text. The check fails when:",
  "",
  "- a guide names a rule or a declaration that no longer exists.",
  "- an executable section, fault or TLA rule has no step.",
  "- a fault does not match its control and phase.",
  "- a guide names a production file outside the model's review context.",
  "",
  "After a change, run `deno task model-guides` to review the page.",
  "",
  "## The pages",
  "",
  "| Model | What it protects | Bad outcome it rules out |",
  "| --- | --- | --- |",
] as const;

const INDEX_TAIL = [
  "",
  "## The notation key",
  "",
  ...NOTATION_ROWS,
  "",
  ...MODEL_GUIDE_NOTE,
  "",
] as const;
/* jscpd:ignore-end */

export const renderIndex = (guides: readonly ModelGuide[]): string =>
  [
    ...INDEX_HEAD,
    ...guides.map(
      (guide) =>
        `| [${cell(guide.title)}](${guide.module}.md) | ${cell(guide.claim)} | ${cell(guide.badOutcome)} |`,
    ),
    ...INDEX_TAIL,
  ].join("\n");
