import {
  type Envelope,
  StepDefinitionPatternType,
  TestStepResultStatus,
} from "@cucumber/messages";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  failureSummaries,
  mergeWorkerSummaries,
  messageIssues,
  summarizeWorkerMessages,
} from "#scripts/specs/messages.ts";
import {
  focusedTargets,
  parseSpecArgs,
  shouldCheckUnusedSteps,
  shouldRunFocusedSpecs,
  specRunOptions,
} from "#scripts/specs/options.ts";
import { putsThingsBack } from "#test/specs/support/memory.ts";
import {
  addDatabaseCleanup,
  requiredWorldValue,
} from "#test/specs/support/world.ts";

const timestamp = { nanos: 0, seconds: 0 };
const startedCase: Envelope = {
  testCaseStarted: {
    attempt: 0,
    id: "started",
    testCaseId: "case",
    timestamp,
  },
};

const stepDefinition = (id: string): Envelope => ({
  stepDefinition: {
    id,
    pattern: {
      source: id,
      type: StepDefinitionPatternType.CUCUMBER_EXPRESSION,
    },
    sourceReference: { uri: "compatibility.steps.ts" },
  },
});

describe("Cucumber runner", () => {
  it("rejects a run that selected no scenarios", () => {
    expect(messageIssues([], false)).toEqual([
      "Cucumber selected no scenarios",
    ]);
  });

  it("rejects retries", () => {
    expect(
      messageIssues(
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
      messageIssues(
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

  it("reports unused definitions", () => {
    expect(
      messageIssues(
        [
          startedCase,
          stepDefinition("unused"),
          stepDefinition("used"),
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
    ).toEqual(["Unused Cucumber step definition unused"]);
  });

  it("allows focused runs to leave unrelated definitions unused", () => {
    expect(
      messageIssues([startedCase, stepDefinition("unused")], false),
    ).toEqual([]);
    expect(shouldCheckUnusedSteps({})).toBe(true);
    expect(shouldCheckUnusedSteps({ paths: ["specs/example.feature"] })).toBe(
      false,
    );
    expect(shouldCheckUnusedSteps({ tags: "@risk:high" })).toBe(false);
  });

  it("extracts concise failure summaries for failed steps and run hooks", () => {
    expect(
      failureSummaries([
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
      ]),
    ).toEqual([
      'A visitor pays with Stripe: Error: could not locate field "card number"',
      "Run hook: Error: cloudflared tunnel failed",
      "Scenario: failed without an error message",
    ]);
    expect(failureSummaries([startedCase])).toEqual([]);
  });

  it("clears the encryption key after database cleanup fails", async () => {
    const calls: string[] = [];
    const databaseError = new Error("database cleanup failed");
    const world = { cleanup: putsThingsBack() };
    addDatabaseCleanup(
      world,
      () => {
        calls.push("database");
        throw databaseError;
      },
      () => {
        calls.push("encryption key");
      },
    );

    const error = await world.cleanup.runAll().catch((error: unknown) => error);
    expect(calls).toEqual(["database", "encryption key"]);
    expect(error).toBe(databaseError);
  });

  it("returns a required World value", () => {
    expect(requiredWorldValue("stored", "result")).toBe("stored");
  });

  it("rejects a missing required World value", () => {
    expect(() => requiredWorldValue(undefined, "result")).toThrow(
      "result was not set",
    );
  });

  it("parses focused paths, coverage, and a tag expression", () => {
    expect(parseSpecArgs(["specs/a.feature", "--tags", "@risk:high"])).toEqual({
      paths: ["specs/a.feature"],
      tags: "@risk:high",
    });
    expect(parseSpecArgs(["--coverage"])).toEqual({
      coverage: true,
      paths: [],
    });
    expect(
      parseSpecArgs(["--coverage", "specs/a.feature", "--tags", "@risk:high"]),
    ).toEqual({
      coverage: true,
      paths: ["specs/a.feature"],
      tags: "@risk:high",
    });
    expect(parseSpecArgs([])).toEqual({ paths: [] });
  });

  it("builds spec run options from parsed paths and tags", () => {
    expect(specRunOptions(["specs/a.feature"], "@risk:high")).toEqual({
      paths: ["specs/a.feature"],
      tags: "@risk:high",
    });
    expect(specRunOptions([])).toEqual({});
  });

  it("merges worker message summaries across parallel coverage workers", () => {
    const stepWithLocation = (
      id: string,
      pattern: string,
      line: number,
    ): Envelope => ({
      stepDefinition: {
        id,
        pattern: {
          source: pattern,
          type: StepDefinitionPatternType.CUCUMBER_EXPRESSION,
        },
        sourceReference: { location: { line }, uri: "steps.ts" },
      },
    });
    const anonymousStep: Envelope = {
      stepDefinition: {
        id: "anon-id",
        pattern: {
          source: "orphan step",
          type: StepDefinitionPatternType.CUCUMBER_EXPRESSION,
        },
        sourceReference: {},
      },
    };
    const workerA = summarizeWorkerMessages(
      [
        startedCase,
        stepWithLocation("uuid-a1", "step one", 10),
        stepWithLocation("uuid-a2", "step two", 20),
        anonymousStep,
        {
          testCase: {
            id: "case-a",
            pickleId: "pickle-a",
            testSteps: [{ id: "ts-a", stepDefinitionIds: ["uuid-a1"] }],
          },
        },
      ],
      true,
    );
    const workerB = summarizeWorkerMessages(
      [
        startedCase,
        stepWithLocation("uuid-b1", "step one", 10),
        stepWithLocation("uuid-b2", "step two", 20),
        anonymousStep,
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
      failures: ["Unused Cucumber step definition unknown:0:orphan step"],
      issues: ["Unused Cucumber step definition unknown:0:orphan step"],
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

    const failedWorker = summarizeWorkerMessages(
      [
        startedCase,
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
      ],
      false,
    );
    expect(mergeWorkerSummaries([workerA, failedWorker], false)).toEqual({
      failures: ["Scenario: AssertionError: wrong total"],
      issues: [],
      success: false,
    });
  });

  it("rejects missing and unknown command options", () => {
    expect(() => parseSpecArgs(["--tags"])).toThrow(
      "--tags needs a tag expression",
    );
    expect(() => parseSpecArgs(["--unknown"])).toThrow(
      "Unknown specs option --unknown",
    );
    expect(() => parseSpecArgs(["--unknown", "--tags"])).toThrow(
      "Unknown specs option --unknown",
    );
    expect(() => parseSpecArgs(["--tags", "--foo", "--bar"])).toThrow(
      "--tags needs a tag expression",
    );
    expect(() => parseSpecArgs(["--tags", "", "--bar"])).toThrow(
      "--tags needs a tag expression",
    );
  });

  it("partitions mixed direct and Cucumber focused targets", () => {
    expect(
      focusedTargets([
        "test/shared/example.test.ts",
        "specs/example.feature",
        "--filter",
        "direct test",
        "--tags",
        "@risk:high",
      ]),
    ).toEqual({
      specPaths: ["specs/example.feature"],
      tags: "@risk:high",
      testArgs: ["test/shared/example.test.ts", "--filter", "direct test"],
    });
    expect(() => focusedTargets(["specs/example.feature", "--tags"])).toThrow(
      "--tags needs a tag expression",
    );
    expect(() =>
      focusedTargets(["specs/example.feature", "--tags", "--unknown"]),
    ).toThrow("--tags needs a tag expression");
    expect(focusedTargets(["specs/example.feature"])).toEqual({
      specPaths: ["specs/example.feature"],
      testArgs: [],
    });
  });

  it("routes a directory under specs to Cucumber", () => {
    expect(focusedTargets(["specs/payments"])).toEqual({
      specPaths: ["specs/payments"],
      testArgs: [],
    });
  });

  it("does not treat a tag expression as a Feature path", () => {
    const targets = focusedTargets(["--tags", "@case:payment.feature"]);
    expect(targets).toEqual({
      specPaths: [],
      tags: "@case:payment.feature",
      testArgs: [],
    });
    expect(shouldRunFocusedSpecs(targets)).toBe(true);
    expect(shouldRunFocusedSpecs({ specPaths: [], testArgs: [] })).toBe(false);
  });

  it("skips the stories when the focused run carries a name filter", () => {
    expect(
      shouldRunFocusedSpecs(
        focusedTargets([
          "test/shared/example.test.ts",
          "specs/example.feature",
          "--filter",
          "direct test",
        ]),
      ),
    ).toBe(false);
    expect(
      shouldRunFocusedSpecs(focusedTargets(["--tags", "@risk:high"])),
    ).toBe(true);
  });

  it("keeps a Feature-like filter value with the direct test arguments", () => {
    expect(
      focusedTargets([
        "test/shared/example.test.ts",
        "--filter",
        "payment.feature",
      ]),
    ).toEqual({
      specPaths: [],
      testArgs: ["test/shared/example.test.ts", "--filter", "payment.feature"],
    });
  });

  it("keeps Feature-like Deno option and script values with direct tests", () => {
    expect(
      focusedTargets([
        "test/shared/example.test.ts",
        "--filter=payment.feature",
        "--junit-path",
        "report.feature",
        "--",
        "script.feature",
      ]),
    ).toEqual({
      specPaths: [],
      testArgs: [
        "test/shared/example.test.ts",
        "--filter=payment.feature",
        "--junit-path",
        "report.feature",
        "--",
        "script.feature",
      ],
    });
    expect(focusedTargets(["--filter"])).toEqual({
      specPaths: [],
      testArgs: ["--filter"],
    });
    expect(focusedTargets(["--filter", "--shuffle"])).toEqual({
      specPaths: [],
      testArgs: ["--filter", "--shuffle"],
    });
  });
});
