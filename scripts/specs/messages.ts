import {
  type Envelope,
  type StepDefinition,
  type TestStep,
  TestStepResultStatus,
} from "@cucumber/messages";
import * as v from "valibot";
import {
  filter,
  flatMap,
  map,
  mapNotNullish,
  requiredMapValue,
  sumOf,
  unique,
} from "#fp";
import { integerAtLeast } from "#shared/validation/number.ts";
import { NonEmptyTextSchema } from "#shared/validation/string.ts";

const nonEmptyTextList = v.array(NonEmptyTextSchema);

export const WorkerMessageSummarySchema = v.strictObject({
  definedSteps: nonEmptyTextList,
  failures: nonEmptyTextList,
  issues: nonEmptyTextList,
  resultSuccess: v.boolean(),
  startedCases: integerAtLeast(0),
  usedSteps: nonEmptyTextList,
});

export type WorkerMessageSummary = v.InferOutput<
  typeof WorkerMessageSummarySchema
>;

export interface SpecRunSummary {
  failures: string[];
  success: boolean;
}

const REJECTED_STATUSES = new Set([
  TestStepResultStatus.AMBIGUOUS,
  TestStepResultStatus.PENDING,
  TestStepResultStatus.SKIPPED,
  TestStepResultStatus.UNDEFINED,
]);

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
  map((key: string) => `Unused Cucumber step definition ${key}`)(
    filter((key: string) => !used.has(key))(definitions),
  );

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
const failureSummaries = (messages: readonly Envelope[]): string[] => {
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

const stepLocation = (step: StepDefinition): string => {
  const uri = step.sourceReference.uri;
  const line = step.sourceReference.location?.line;
  const column = step.sourceReference.location?.column;
  if (uri === undefined) return "";
  if (line === undefined) return uri;
  return column === undefined ? `${uri}:${line}` : `${uri}:${line}:${column}`;
};

/** Stable cross-worker key for a step definition (raw ids are random UUIDs). */
const stableStepKey = (step: StepDefinition): string => {
  const location = stepLocation(step);
  const prefix = location.length > 0 ? `${location} ` : "";
  return `${prefix}[${step.pattern.type}] ${step.pattern.source}`;
};

/** Summarize one Cucumber run's messages for single- or multi-worker evaluation. */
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
  const usedSteps = unique(
    map((id: string) => requiredMapValue(keyById, id))(
      unique(flatMap(usedDefinitionIds)(messages)),
    ),
  );
  const startedCases = filter(
    (message: Envelope) => message.testCaseStarted !== undefined,
  )(messages).length;
  return {
    definedSteps: unique([...keyById.values()]),
    failures: failureSummaries(messages),
    issues: unique(flatMap(executionIssues)(messages)).toSorted(),
    resultSuccess,
    startedCases,
    usedSteps,
  };
};

const selectionIssues = (
  summaries: readonly WorkerMessageSummary[],
): string[] => {
  const startedCases = sumOf((s: WorkerMessageSummary) => s.startedCases)(
    summaries,
  );
  if (startedCases === 0) return ["Cucumber selected no scenarios"];
  if (summaries.some((s) => s.startedCases === 0)) {
    return ["A Cucumber worker started no scenarios"];
  }
  return [];
};

/** Merge one or more worker summaries into one run outcome. */
export const mergeWorkerSummaries = (
  summaries: readonly WorkerMessageSummary[],
  enforceUnused: boolean,
): { failures: string[]; issues: string[]; success: boolean } => {
  const defined = unique(summaries.flatMap((s) => s.definedSteps));
  const used = new Set(summaries.flatMap((s) => s.usedSteps));
  const issues = unique([
    ...selectionIssues(summaries),
    ...summaries.flatMap((s) => s.issues),
    ...(enforceUnused ? unusedIssues(defined, used) : []),
  ]).toSorted();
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

/** Log every run-level issue and return the caller-facing summary. */
export const reportSpecOutcome = (merged: {
  failures: string[];
  issues: string[];
  success: boolean;
}): SpecRunSummary => {
  for (const issue of merged.issues) console.error(issue);
  return { failures: merged.failures, success: merged.success };
};
