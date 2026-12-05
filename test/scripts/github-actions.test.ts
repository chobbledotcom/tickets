/** Direct tests for the shared GitHub Actions result-file appends. */

import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  actionsRunUrl,
  appendStepSummary,
  publishExecutedResult,
} from "#scripts/github-actions.ts";
import { withEnv } from "#test-utils/env.ts";
import { tempDir, tempFile } from "#test-utils/files.ts";

describe("appendStepSummary", () => {
  test("appends the Markdown to the named file and reports the write", () => {
    using file = tempFile({ prefix: "gha-summary-" });
    using _env = withEnv({ GITHUB_STEP_SUMMARY: file.path });
    expect(appendStepSummary("## first\n")).toBe(true);
    expect(appendStepSummary("## second\n")).toBe(true);
    expect(Deno.readTextFileSync(file.path)).toBe("## first\n## second\n");
  });

  test("does nothing outside GitHub Actions", () => {
    using _env = withEnv({ GITHUB_STEP_SUMMARY: undefined });
    expect(appendStepSummary("## unseen\n")).toBe(false);
  });

  test("never throws when the named path cannot be written", () => {
    using dir = tempDir({ prefix: "gha-summary-dir-" });
    using _env = withEnv({ GITHUB_STEP_SUMMARY: dir.path });
    expect(appendStepSummary("## unwritable\n")).toBe(false);
  });
});

describe("publishExecutedResult", () => {
  test("appends the executed handshake to the job output file", () => {
    using file = tempFile({ prefix: "gha-output-" });
    using _env = withEnv({ GITHUB_OUTPUT: file.path });
    expect(publishExecutedResult()).toBe(true);
    expect(Deno.readTextFileSync(file.path)).toBe("result=executed\n");
  });

  test("does nothing outside GitHub Actions", () => {
    using _env = withEnv({ GITHUB_OUTPUT: undefined });
    expect(publishExecutedResult()).toBe(false);
  });

  test("throws when the required handshake cannot be written", () => {
    using dir = tempDir({ prefix: "gha-output-dir-" });
    using _env = withEnv({ GITHUB_OUTPUT: dir.path });
    expect(() => publishExecutedResult()).toThrow();
  });
});

describe("actionsRunUrl", () => {
  test("builds the workflow run URL when all three GitHub Actions vars are set", () => {
    using _env = withEnv({
      GITHUB_REPOSITORY: "chobbledotcom/tickets",
      GITHUB_RUN_ID: "47266316110",
      GITHUB_SERVER_URL: "https://github.com",
    });
    expect(actionsRunUrl()).toBe(
      "https://github.com/chobbledotcom/tickets/actions/runs/47266316110",
    );
  });

  test("returns undefined when any required GitHub Actions var is unset or blank", () => {
    using _missingRun = withEnv({
      GITHUB_REPOSITORY: "chobbledotcom/tickets",
      GITHUB_RUN_ID: undefined,
      GITHUB_SERVER_URL: "https://github.com",
    });
    expect(actionsRunUrl()).toBe(undefined);

    using _blankServer = withEnv({
      GITHUB_REPOSITORY: "chobbledotcom/tickets",
      GITHUB_RUN_ID: "47266316110",
      GITHUB_SERVER_URL: "   ",
    });
    expect(actionsRunUrl()).toBe(undefined);
  });
});
