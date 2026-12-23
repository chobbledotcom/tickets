import { assertStringIncludes } from "@std/assert";
import { describe, it } from "@std/testing/bdd";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import {
  readTestWorkflow,
  TEST_WORKFLOW_PATH,
  workflowJobBody,
} from "./test-workflow.ts";

/** A GitHub expression, built without a template placeholder in the source. */
const githubValue = (expression: string): string =>
  ["$", "{{ ", expression, " }}"].join("");

/** The `on:` block, which ends at the next top-level key. */
const triggers = (workflow: string): string => {
  const start = workflow.indexOf("\non:\n");
  if (start < 0) throw new Error(`${TEST_WORKFLOW_PATH} declares no triggers`);
  const body = workflow.slice(start + 1);
  const end = body.search(/\n[a-z]/);
  return end < 0 ? body : body.slice(0, end);
};

describe("Test workflow triggers", () => {
  it("runs on non-draft pull requests and never duplicates on push", async () => {
    const onBlock = triggers(await readTestWorkflow());
    expectIncludesAll(onBlock, [
      "pull_request:",
      "types: [opened, synchronize, reopened, ready_for_review]",
    ]);
    assertStringIncludes(
      workflowJobBody(await readTestWorkflow(), "static"),
      `if: ${githubValue("github.event_name != 'pull_request' || !github.event.pull_request.draft")}`,
    );
    if (onBlock.includes("push:")) {
      throw new Error("test.yml must trigger on pull_request instead of push");
    }
  });

  it("still reports on a merge queue branch", async () => {
    // `checks`, `specs`, and `test` are required status checks on `main`
    // (ruleset 21611101, required as of issue #2295). Once checks are
    // required, a queue branch with no `merge_group` run reports nothing,
    // and the queue waits for a check that never arrives.
    assertStringIncludes(triggers(await readTestWorkflow()), "merge_group:");
  });

  it("skips model-checks only when model-plan reports no uncached models", async () => {
    const workflow = await readTestWorkflow();
    expectIncludesAll(workflowJobBody(workflow, "model-plan"), [
      "verify:models --plan",
      "has_models:",
    ]);
    expectIncludesAll(workflowJobBody(workflow, "model-checks"), [
      `if: ${githubValue("needs.model-plan.outputs.has_models == 'true'")}`,
    ]);
    expectIncludesAll(workflowJobBody(workflow, "checks"), [
      `HAS_MODELS: ${githubValue("needs.model-plan.outputs.has_models")}`,
      'if [ "$HAS_MODELS" = false ] && [ "$MODELS_RESULT" = skipped ]; then',
    ]);
  });

  it("runs three test shards and merges Cucumber spec coverage into the test gate job", async () => {
    const workflow = await readTestWorkflow();
    expectIncludesAll(workflowJobBody(workflow, "test-shards"), [
      "shard: [1, 2, 3]",
      `--shard "${githubValue("matrix.shard")}/3"`,
    ]);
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
      "for shard in 1 2 3; do",
    ]);
  });
});
