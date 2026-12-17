/**
 * A throwaway Feature with two Outline examples, plus the folders a run needs,
 * so a test can drive a real Cucumber run without touching the real specs.
 */

import { stub } from "@std/testing/mock";
import type { SpecRunEnvironment } from "#scripts/specs/run.ts";
import { SPEC_RUNS_PATH_ENV } from "#test/scripts/specs/fixtures/record-step.ts";

export const WORKING_OUTLINE_STEPS =
  "test/scripts/specs/fixtures/selected.steps.ts";

export interface OutlineFixture {
  directory: string;
  environment: SpecRunEnvironment;
  featurePath: string;
  runsPath: string;
}

export const createOutlineFixture = async (
  support: string,
): Promise<OutlineFixture> => {
  const directory = await Deno.makeTempDir();
  const featurePath = `${directory}/outline.feature`;
  const runsPath = `${directory}/runs.txt`;
  await Deno.writeTextFile(
    featurePath,
    `
@story:payments.outline-selection
@owner:payments @risk:high
@actor:customer @edition:managed
Feature: Select a payment example
  A stable case id selects one example from a Scenario Outline.

  @rule:payments.outline-selection-rule
  Rule: One example is selected
    Only the requested example is run.

    Scenario Outline: Payment result <label>
      Given a selected example runs

      Examples:
        | case_id                  | label  |
        | payment.selection-first  | first  |
        | payment.selection-second | second |
`,
  );
  return {
    directory,
    environment: {
      env: { [SPEC_RUNS_PATH_ENV]: runsPath },
      reportDir: `${directory}/reports`,
      support: [support],
    },
    featurePath,
    runsPath,
  };
};

export const removeOutlineFixture = async (
  fixture: OutlineFixture,
): Promise<void> => {
  await Deno.remove(fixture.directory, { recursive: true });
};

/** Run `body` against a temporary Outline fixture, cleaning it up afterwards. */
export const withOutline = async (
  body: (fixture: OutlineFixture) => Promise<void>,
  support = WORKING_OUTLINE_STEPS,
): Promise<void> => {
  const fixture = await createOutlineFixture(support);
  try {
    await body(fixture);
  } finally {
    await removeOutlineFixture(fixture);
  }
};

/** Run `task` while capturing everything written to `console.error`. */
export const collectComplaints = async <Result>(
  task: () => Promise<Result>,
): Promise<{ complaints: string[]; result: Result }> => {
  const complaints: string[] = [];
  using _error = stub(console, "error", (...parts: unknown[]) => {
    // single-assignment-ignore: records console.error lines emitted during run
    complaints.push(parts.map(String).join(" "));
  });
  const result = await task();
  return { complaints, result };
};
