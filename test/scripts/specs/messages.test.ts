import {
  type Envelope,
  StepDefinitionPatternType,
  TestStepResultStatus,
} from "@cucumber/messages";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  mergeWorkerSummaries,
  summarizeWorkerMessages,
} from "#scripts/specs/messages.ts";

const timestamp = { nanos: 0, seconds: 0 };
const startedCase: Envelope = {
  testCaseStarted: {
    attempt: 0,
    id: "started",
    testCaseId: "case",
    timestamp,
  },
};

const stepDefinition = (
  id: string,
  options: {
    column?: number;
    line?: number;
    source?: string;
    type?: StepDefinitionPatternType;
    uri?: string;
  } = {},
): Envelope => ({
  stepDefinition: {
    id,
    pattern: {
      source: options.source ?? id,
      type: options.type ?? StepDefinitionPatternType.CUCUMBER_EXPRESSION,
    },
    sourceReference: {
      ...(options.uri === undefined ? {} : { uri: options.uri }),
      ...(options.line === undefined
        ? {}
        : {
            location: {
              ...(options.column === undefined
                ? {}
                : { column: options.column }),
              line: options.line,
            },
          }),
    },
  },
});

const singleRunIssues = (
  messages: Envelope[],
  enforceUnused: boolean,
): string[] =>
  mergeWorkerSummaries([summarizeWorkerMessages(messages, true)], enforceUnused)
    .issues;

describe("Cucumber messages", () => {
  it("rejects a run that selected no scenarios", () => {
    expect(singleRunIssues([], false)).toEqual([
      "Cucumber selected no scenarios",
    ]);
  });

  it("rejects retries", () => {
    expect(
      singleRunIssues(
        [
          startedCase,
          {
            testCaseStarted: {
              attempt: 1,
              id: "start",
              testCaseId: "case",
              timestamp,
            },
          },
        ],
        false,
      ),
    ).toEqual(["Cucumber retries are forbidden"]);
  });

  it("rejects skipped steps", () => {
    expect(
      singleRunIssues(
        [
          startedCase,
          {
            testStepFinished: {
              testCaseStartedId: "start",
              testStepId: "step",
              testStepResult: {
                duration: timestamp,
                message: "",
                status: TestStepResultStatus.SKIPPED,
              },
              timestamp,
            },
          },
        ],
        false,
      ),
    ).toEqual(["Cucumber step finished as SKIPPED"]);
  });

  it("reports unused definitions using stable location, pattern type, and source", () => {
    expect(
      singleRunIssues(
        [
          startedCase,
          stepDefinition("unused", { uri: "compatibility.steps.ts" }),
          stepDefinition("used", {
            column: 3,
            line: 12,
            uri: "compatibility.steps.ts",
          }),
          {
            testCase: {
              id: "case",
              pickleId: "pickle",
              testSteps: [
                { id: "hook" },
                { id: "step", stepDefinitionIds: ["used"] },
              ],
            },
          },
        ],
        true,
      ),
    ).toEqual([
      "Unused Cucumber step definition compatibility.steps.ts [CUCUMBER_EXPRESSION] unused",
    ]);
  });

  it("distinguishes regular-expression and Cucumber-expression steps at the same location", () => {
    expect(
      singleRunIssues(
        [
          startedCase,
          stepDefinition("expr", {
            line: 10,
            source: "{int} items",
            type: StepDefinitionPatternType.CUCUMBER_EXPRESSION,
            uri: "steps.ts",
          }),
          stepDefinition("regex", {
            line: 10,
            source: "{int} items",
            type: StepDefinitionPatternType.REGULAR_EXPRESSION,
            uri: "steps.ts",
          }),
          {
            testCase: {
              id: "case",
              pickleId: "pickle",
              testSteps: [{ id: "step", stepDefinitionIds: ["expr"] }],
            },
          },
        ],
        true,
      ),
    ).toEqual([
      "Unused Cucumber step definition steps.ts:10 [REGULAR_EXPRESSION] {int} items",
    ]);
  });

  it("rejects a test step referencing an unknown step definition id", () => {
    expect(() =>
      summarizeWorkerMessages(
        [
          startedCase,
          {
            testCase: {
              id: "case",
              pickleId: "pickle",
              testSteps: [{ id: "step", stepDefinitionIds: ["missing-id"] }],
            },
          },
        ],
        true,
      ),
    ).toThrow("Missing map key missing-id");
  });

  it("allows focused runs to leave unrelated definitions unused", () => {
    expect(
      singleRunIssues(
        [startedCase, stepDefinition("unused", { uri: "steps.ts" })],
        false,
      ),
    ).toEqual([]);
  });

  it("extracts concise failure summaries for failed steps and run hooks", () => {
    expect(
      summarizeWorkerMessages(
        [
          {
            pickle: {
              astNodeIds: [],
              id: "pickle-1",
              language: "en",
              name: "A visitor pays with Stripe",
              steps: [],
              tags: [],
              uri: "live.feature",
            },
          },
          {
            testCase: {
              id: "case-1",
              pickleId: "pickle-1",
              testSteps: [],
            },
          },
          {
            testCaseStarted: {
              attempt: 0,
              id: "started-1",
              testCaseId: "case-1",
              timestamp,
            },
          },
          {
            testStepFinished: {
              testCaseStartedId: "started-1",
              testStepId: "step-1",
              testStepResult: {
                duration: timestamp,
                message:
                  'Error: could not locate field "card number"\n    at fillFirst',
                status: TestStepResultStatus.FAILED,
              },
              timestamp,
            },
          },
          {
            testRunHookFinished: {
              result: {
                duration: timestamp,
                message: "Error: cloudflared tunnel failed\n    at startTunnel",
                status: TestStepResultStatus.FAILED,
              },
              testRunHookStartedId: "hook-1",
              timestamp,
            },
          },
          {
            testStepFinished: {
              testCaseStartedId: "unknown-start",
              testStepId: "step-2",
              testStepResult: {
                duration: timestamp,
                message: "   ",
                status: TestStepResultStatus.FAILED,
              },
              timestamp,
            },
          },
        ],
        false,
      ).failures,
    ).toEqual([
      'A visitor pays with Stripe: Error: could not locate field "card number"',
      "Run hook: Error: cloudflared tunnel failed",
      "Scenario: failed without an error message",
    ]);
    expect(summarizeWorkerMessages([startedCase], true).failures).toEqual([]);
  });

  it("merges worker message summaries across parallel coverage workers", () => {
    const workerA = summarizeWorkerMessages(
      [
        startedCase,
        stepDefinition("uuid-a1", {
          column: 1,
          line: 10,
          source: "step one",
          uri: "steps.ts",
        }),
        stepDefinition("uuid-a2", {
          line: 20,
          source: "step two",
          uri: "steps.ts",
        }),
        stepDefinition("anon-id", { source: "orphan step" }),
        {
          testCase: {
            id: "case-a",
            pickleId: "pickle-a",
            testSteps: [
              { id: "hook-a" },
              { id: "ts-a", stepDefinitionIds: ["uuid-a1"] },
            ],
          },
        },
      ],
      true,
    );
    const workerB = summarizeWorkerMessages(
      [
        startedCase,
        stepDefinition("uuid-b1", {
          column: 1,
          line: 10,
          source: "step one",
          uri: "steps.ts",
        }),
        stepDefinition("uuid-b2", {
          line: 20,
          source: "step two",
          uri: "steps.ts",
        }),
        stepDefinition("anon-id", { source: "orphan step" }),
        {
          testCase: {
            id: "case-b",
            pickleId: "pickle-b",
            testSteps: [{ id: "ts-b", stepDefinitionIds: ["uuid-b2"] }],
          },
        },
      ],
      true,
    );

    expect(mergeWorkerSummaries([workerA, workerB], true)).toEqual({
      failures: [
        "Unused Cucumber step definition [CUCUMBER_EXPRESSION] orphan step",
      ],
      issues: [
        "Unused Cucumber step definition [CUCUMBER_EXPRESSION] orphan step",
      ],
      success: false,
    });
    expect(mergeWorkerSummaries([workerA, workerB], false)).toEqual({
      failures: [],
      issues: [],
      success: true,
    });

    const emptyWorker = summarizeWorkerMessages([], true);
    expect(mergeWorkerSummaries([emptyWorker], false)).toEqual({
      failures: ["Cucumber selected no scenarios"],
      issues: ["Cucumber selected no scenarios"],
      success: false,
    });
    expect(mergeWorkerSummaries([workerA, emptyWorker], false)).toEqual({
      failures: ["A Cucumber worker started no scenarios"],
      issues: ["A Cucumber worker started no scenarios"],
      success: false,
    });

    const failedAndSkippedWorker = summarizeWorkerMessages(
      [
        startedCase,
        {
          testCaseStarted: {
            attempt: 1,
            id: "retry-start",
            testCaseId: "case",
            timestamp,
          },
        },
        {
          testStepFinished: {
            testCaseStartedId: "started",
            testStepId: "step",
            testStepResult: {
              duration: timestamp,
              message: "AssertionError: wrong total",
              status: TestStepResultStatus.FAILED,
            },
            timestamp,
          },
        },
        {
          testStepFinished: {
            testCaseStartedId: "started",
            testStepId: "step-2",
            testStepResult: {
              duration: timestamp,
              message: "",
              status: TestStepResultStatus.SKIPPED,
            },
            timestamp,
          },
        },
      ],
      false,
    );
    expect(
      mergeWorkerSummaries([workerA, failedAndSkippedWorker], false),
    ).toEqual({
      failures: [
        "Scenario: AssertionError: wrong total",
        "Cucumber retries are forbidden",
        "Cucumber step finished as SKIPPED",
      ],
      issues: [
        "Cucumber retries are forbidden",
        "Cucumber step finished as SKIPPED",
      ],
      success: false,
    });
  });
});
