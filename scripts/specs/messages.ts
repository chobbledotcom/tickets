import {
  type Envelope,
  type TestStep,
  TestStepResultStatus,
} from "@cucumber/messages";
import { filter, flatMap, map, mapNotNullish } from "#fp";

const REJECTED_STATUSES = new Set([
  TestStepResultStatus.AMBIGUOUS,
  TestStepResultStatus.PENDING,
  TestStepResultStatus.SKIPPED,
  TestStepResultStatus.UNDEFINED,
]);

const definitionId = (message: Envelope): string | undefined =>
  message.stepDefinition?.id;

const usedDefinitionIds = (message: Envelope): string[] =>
  flatMap((step: TestStep) => [...(step.stepDefinitionIds ?? [])])([
    ...(message.testCase?.testSteps ?? []),
  ]);

const executionIssues = (message: Envelope): string[] => {
  const status = message.testStepFinished?.testStepResult?.status;
  return [
    ...((message.testCaseStarted?.attempt ?? 0) > 0
      ? ["Cucumber retries are forbidden"]
      : []),
    ...(status && REJECTED_STATUSES.has(status)
      ? [`Cucumber step finished as ${status}`]
      : []),
  ];
};

const unusedIssues = (definitions: string[], used: Set<string>): string[] =>
  map((id: string) => `Unused Cucumber step definition ${id}`)(
    filter((id: string) => !used.has(id))(definitions),
  );

export const messageIssues = (
  messages: Envelope[],
  enforceUnused: boolean,
): string[] => {
  const definitions = mapNotNullish(definitionId)(messages);
  const used = new Set(flatMap(usedDefinitionIds)(messages));
  const issues = [
    ...(messages.some((message) => message.testCaseStarted)
      ? []
      : ["Cucumber selected no scenarios"]),
    ...flatMap(executionIssues)(messages),
    ...(enforceUnused ? unusedIssues(definitions, used) : []),
  ];
  return [...new Set(issues)].toSorted();
};

const firstErrorLine = (message: string | undefined): string => {
  const first = message
    ?.split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return first ?? "failed without an error message";
};

const envelopeMap = (
  messages: readonly Envelope[],
  pick: (message: Envelope) => readonly [string, string] | undefined,
): Map<string, string> => new Map(mapNotNullish(pick)(messages));

const scenarioNameByStartId = (
  messages: readonly Envelope[],
): Map<string, string> => {
  const pickles = envelopeMap(messages, (m) =>
    m.pickle ? ([m.pickle.id, m.pickle.name] as const) : undefined,
  );
  const testCases = envelopeMap(messages, (m) =>
    m.testCase ? ([m.testCase.id, m.testCase.pickleId] as const) : undefined,
  );
  return envelopeMap(messages, (m) => {
    const started = m.testCaseStarted;
    if (!started) return;
    const pickleId = testCases.get(started.testCaseId);
    const name = pickleId ? pickles.get(pickleId) : undefined;
    return name ? ([started.id, name] as const) : undefined;
  });
};

/** One concise failure line per failed step or run hook in a Cucumber run. */
export const failureSummaries = (messages: readonly Envelope[]): string[] => {
  const scenarioNames = scenarioNameByStartId(messages);
  return mapNotNullish((message: Envelope): string | undefined => {
    const step = message.testStepFinished;
    if (step?.testStepResult.status === TestStepResultStatus.FAILED) {
      const name = scenarioNames.get(step.testCaseStartedId) ?? "Scenario";
      return `${name}: ${firstErrorLine(step.testStepResult.message)}`;
    }
    const hook = message.testRunHookFinished;
    if (hook?.result.status === TestStepResultStatus.FAILED) {
      return `Run hook: ${firstErrorLine(hook.result.message)}`;
    }
    return;
  })(messages);
};
