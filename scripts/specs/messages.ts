import {
  type Envelope,
  type StepDefinition,
  type TestStep,
  TestStepResultStatus,
} from "@cucumber/messages";
import { filter, flatMap, map, mapNotNullish } from "#fp";

export interface WorkerMessageSummary {
  definedSteps: string[];
  failures: string[];
  issues: string[];
  resultSuccess: boolean;
  startedCases: number;
  usedSteps: string[];
}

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

/** Stable cross-worker key for a step definition (raw ids are random UUIDs). */
const stableStepKey = (step: StepDefinition): string => {
  const uri = step.sourceReference.uri ?? "unknown";
  const line = step.sourceReference.location?.line ?? 0;
  return `${uri}:${line}:${step.pattern.source}`;
};

/** Summarize one worker's Cucumber messages for cross-worker merging. */
export const summarizeWorkerMessages = (
  messages: Envelope[],
  resultSuccess: boolean,
): WorkerMessageSummary => {
  const keyById = envelopeMap(messages, (message) =>
    message.stepDefinition
      ? ([
          message.stepDefinition.id,
          stableStepKey(message.stepDefinition),
        ] as const)
      : undefined,
  );
  const usedIds = new Set(flatMap(usedDefinitionIds)(messages));
  const usedSteps = [
    ...new Set(mapNotNullish((id: string) => keyById.get(id))([...usedIds])),
  ];
  const startedCases = filter(
    (message: Envelope) => message.testCaseStarted !== undefined,
  )(messages).length;
  return {
    definedSteps: [...new Set(keyById.values())],
    failures: failureSummaries(messages),
    issues: [...new Set(flatMap(executionIssues)(messages))].toSorted(),
    resultSuccess,
    startedCases,
    usedSteps,
  };
};

/** Merge summaries from parallel coverage workers into one run outcome. */
export const mergeWorkerSummaries = (
  summaries: readonly WorkerMessageSummary[],
  enforceUnused: boolean,
): { failures: string[]; issues: string[]; success: boolean } => {
  const startedCases = summaries.reduce(
    (sum, summary) => sum + summary.startedCases,
    0,
  );
  const defined = [...new Set(summaries.flatMap((s) => s.definedSteps))];
  const used = new Set(summaries.flatMap((s) => s.usedSteps));
  const issues = [
    ...new Set([
      ...(startedCases > 0 ? [] : ["Cucumber selected no scenarios"]),
      ...summaries.flatMap((s) => s.issues),
      ...(enforceUnused ? unusedIssues(defined, used) : []),
    ]),
  ].toSorted();
  const success =
    summaries.every((s) => s.resultSuccess) && issues.length === 0;
  return {
    failures: success
      ? []
      : [...summaries.flatMap((s) => s.failures), ...issues],
    issues,
    success,
  };
};
