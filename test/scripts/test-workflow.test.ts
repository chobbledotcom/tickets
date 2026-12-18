import { assertStringIncludes } from "@std/assert";
import { describe, it } from "@std/testing/bdd";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import {
  readTestWorkflow,
  TEST_WORKFLOW_PATH,
  workflowJobBody,
} from "./test-workflow.ts";

/** The `on:` block, which ends at the next top-level key. */
const triggers = (workflow: string): string => {
  const start = workflow.indexOf("\non:\n");
  if (start < 0) throw new Error(`${TEST_WORKFLOW_PATH} declares no triggers`);
  const body = workflow.slice(start + 1);
  const end = body.search(/\n[a-z]/);
  return end < 0 ? body : body.slice(0, end);
};

describe("Test workflow triggers", () => {
  it("does not run the suite twice on a merge queue branch", async () => {
    // A queue branch arrives as a push, so without this the suite runs once
    // for `push` and again for `merge_group`. A stalled duplicate once timed
    // the queue out an hour after the real run had passed.
    assertStringIncludes(
      triggers(await readTestWorkflow()),
      'branches-ignore: [main, "gh-readonly-queue/**"]',
    );
  });

  it("still reports on a merge queue branch", async () => {
    // `checks`, `specs`, and `test` are required status checks on `main`
    // (ruleset 21611101, required as of issue #2295). Once checks are
    // required, a queue branch with no `merge_group` run reports nothing,
    // and the queue waits for a check that never arrives.
    assertStringIncludes(triggers(await readTestWorkflow()), "merge_group:");
  });

  it("still runs on every branch a person pushes", async () => {
    assertStringIncludes(triggers(await readTestWorkflow()), "push:");
  });

  it("merges Cucumber spec coverage into the test gate job", async () => {
    const workflow = await readTestWorkflow();
    expectIncludesAll(workflowJobBody(workflow, "specs"), [
      "run: deno task specs --coverage",
      "run: tar -czf coverage-specs.tar.gz -C coverage .",
      "name: coverage-specs",
      "path: coverage-specs.tar.gz",
    ]);
    expectIncludesAll(workflowJobBody(workflow, "test"), [
      "needs: [test-shards, specs]",
      "name: coverage-specs",
      "path: coverage-specs",
      "tar -xzf coverage-specs/coverage-specs.tar.gz -C coverage",
      "needs.test-shards.result == 'success' && needs.specs.result == 'success'",
    ]);
  });
});
