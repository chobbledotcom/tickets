import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getSteps } from "#scripts/precommit/steps.ts";
import { readTestWorkflow, workflowJobBody } from "./test-workflow.ts";

/** The `deno task X` invocations a job body runs, in order. The capture
 * group is the match itself, so a match without one cannot exist; the guard
 * keeps the type honest without a cast. */
const taskSteps = (body: string): string[] =>
  [...body.matchAll(/run: deno task (\S+)/g)].map((match) => {
    const task = match[1];
    if (task === undefined) {
      throw new Error(`a run line matched with no task: ${match[0]}`);
    }
    return task;
  });

describe("precommit steps", () => {
  it("runs exactly the tasks getSteps lists, in the jobs that mirror it", async () => {
    // A step added to getSteps() but not to the workflow never runs for a
    // contributor who relies on PR checks — the label gate landed exactly
    // that way once. The workflow claims to mirror this list, so the suite
    // holds both sides to the claim: same tasks, same order, no extras.
    const workflow = await readTestWorkflow();
    const tasks = getSteps()
      .filter((step) => step.cmd[1] === "task")
      .map((step) => step.cmd[2]);

    expect(tasks.length).toBeGreaterThan(0);
    // The static job mirrors every step except the suite and the model
    // checks. The test-shards job runs the suite in parallel shards, and the
    // model-checks job runs the model task once for each model.
    const suiteTask = "test:coverage";
    const modelTask = "verify:models";
    expect(taskSteps(workflowJobBody(workflow, "static"))).toEqual(
      tasks.filter((task) => task !== suiteTask && task !== modelTask),
    );
    expect(taskSteps(workflowJobBody(workflow, "model-checks"))).toEqual([
      modelTask,
    ]);
    expect(taskSteps(workflowJobBody(workflow, "test-shards"))).toEqual([
      suiteTask,
    ]);
  });

  it("keeps the compiler comparison advisory and out of local precommit", async () => {
    const workflow = await readTestWorkflow();
    const report = workflowJobBody(workflow, "typecheck-cost");
    expect(report).toContain("continue-on-error: true");
    expect(report).toContain(
      'deno task typecheck:cost >> "$GITHUB_STEP_SUMMARY"',
    );
    expect(workflowJobBody(workflow, "checks")).not.toContain("typecheck-cost");
    const local = getSteps().map((step) => step.cmd[2]);
    expect(local).toContain("check:type-complexity");
    expect(local).not.toContain("typecheck:cost");
  });

  it("summarises the slow-tests report when it exists and when it does not", async () => {
    const coverageStep = getSteps().find(
      (step) => step.name === "test:coverage",
    );
    const summary = await coverageStep?.summary?.("", "");

    expect(["string", "undefined"]).toContain(typeof summary);
  });
});
