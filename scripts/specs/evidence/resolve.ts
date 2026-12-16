import type {
  Background,
  GherkinDocument,
  Pickle,
  Scenario,
  Step,
} from "@cucumber/messages";
import { compact } from "#fp";
import type { SpecCatalog, SpecRule, SpecStory } from "#scripts/specs/types.ts";
import { requireValue } from "#shared/required-value.ts";

interface StableNamedItem {
  description: string;
  id: string;
  name: string;
}

/** A story also carries the Feature file it was authored in, so anything
 * quoting the story can link to its source without guessing the path. */
interface StableStoryItem extends StableNamedItem {
  uri: string;
}

export interface ResolvedEvidenceScenario {
  case: { id: string; name: string };
  rule: StableNamedItem;
  steps: Array<{ keyword: string; text: string }>;
  story: StableStoryItem;
}

interface AstIndex {
  lines: Map<string, number>;
  steps: Map<string, Step>;
}

interface AstEntries {
  lines: Array<readonly [string, number]>;
  steps: Array<readonly [string, Step]>;
}

const lineEntry = (node: {
  id: string;
  location: { line: number };
}): readonly [string, number] => [node.id, node.location.line];

const stepContainerEntries = (
  node: Pick<Background, "id" | "location" | "steps">,
): AstEntries => ({
  lines: [lineEntry(node)],
  steps: node.steps.map((step) => [step.id, step] as const),
});

const scenarioEntries = (scenario: Scenario): AstEntries => {
  const base = stepContainerEntries(scenario);
  return {
    lines: [
      ...base.lines,
      ...scenario.examples.flatMap((examples) =>
        compact([examples, examples.tableHeader, ...examples.tableBody]).map(
          lineEntry,
        ),
      ),
    ],
    steps: base.steps,
  };
};

type FeatureChild = NonNullable<GherkinDocument["feature"]>["children"][number];
type StoryRule = NonNullable<FeatureChild["rule"]>;
type ScenarioChild = Pick<FeatureChild, "background" | "scenario">;

const mergeEntries = (parts: readonly AstEntries[]): AstEntries => ({
  lines: parts.flatMap((part) => part.lines),
  steps: parts.flatMap((part) => part.steps),
});

const scenarioChildEntries = (child: ScenarioChild): AstEntries =>
  mergeEntries([
    ...compact([child.background]).map(stepContainerEntries),
    ...compact([child.scenario]).map(scenarioEntries),
  ]);

const ruleEntries = (rule: StoryRule): AstEntries =>
  mergeEntries([
    { lines: [lineEntry(rule)], steps: [] },
    ...rule.children.map(scenarioChildEntries),
  ]);

const featureChildEntries = (child: FeatureChild): AstEntries =>
  mergeEntries([
    scenarioChildEntries(child),
    ...compact([child.rule]).map(ruleEntries),
  ]);

const astIndex = (document: GherkinDocument): AstIndex => {
  const feature = document.feature;
  if (!feature) throw new Error("Evidence Gherkin document has no Feature");
  const { lines, steps } = mergeEntries(
    feature.children.map(featureChildEntries),
  );
  return { lines: new Map(lines), steps: new Map(steps) };
};

interface CatalogMatch {
  caseId: string;
  rule: SpecRule;
  story: SpecStory;
}

const matchesAtLines = (
  catalog: SpecCatalog,
  uri: string,
  lines: Set<number>,
): CatalogMatch[] =>
  catalog.stories.flatMap((story) =>
    story.uri === uri
      ? story.rules.flatMap((rule) =>
          rule.cases.flatMap((specCase) =>
            lines.has(specCase.line)
              ? [{ caseId: specCase.id, rule, story }]
              : [],
          ),
        )
      : [],
  );

const stableItem = (item: SpecRule | SpecStory): StableNamedItem => ({
  description: item.description,
  id: item.id,
  name: item.name,
});

const stableStory = (story: SpecStory): StableStoryItem => ({
  ...stableItem(story),
  uri: story.uri,
});

const resolvedSteps = (
  pickle: Pickle,
  steps: Map<string, Step>,
): Array<{ keyword: string; text: string }> =>
  pickle.steps.map((pickleStep) => {
    const authored = pickleStep.astNodeIds
      .map((id) => steps.get(id))
      .find((step) => step !== undefined);
    if (!authored) {
      throw new Error(`Could not resolve authored step ${pickleStep.text}`);
    }
    return { keyword: authored.keyword.trim(), text: pickleStep.text };
  });

export const resolveEvidenceScenario = (
  catalog: SpecCatalog,
  document: GherkinDocument,
  pickle: Pickle,
): ResolvedEvidenceScenario => {
  const index = astIndex(document);
  const lines = new Set(
    pickle.astNodeIds
      .map((id) => index.lines.get(id))
      .filter((line): line is number => line !== undefined),
  );
  const matches = matchesAtLines(catalog, pickle.uri, lines);
  if (matches.length !== 1) {
    throw new Error(
      `Could not resolve one stable case for Cucumber Pickle ${pickle.name}`,
    );
  }
  const match = requireValue(matches[0], "Resolved evidence case is missing");
  return {
    case: { id: match.caseId, name: pickle.name },
    rule: stableItem(match.rule),
    steps: resolvedSteps(pickle, index.steps),
    story: stableStory(match.story),
  };
};
