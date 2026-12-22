import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { modelNames } from "#scripts/verify-models/jobs.ts";
import { VERIFICATION_MODULES } from "#scripts/verify-models/registry.ts";
import {
  DEFAULT_RUNNER,
  MODEL_RUNNERS,
  modelRuns,
  runnerFor,
} from "#scripts/verify-models/runners.ts";

describe("model runners", () => {
  it("names only registered models, so a rename cannot leave a stale entry", () => {
    const registered = modelNames(VERIFICATION_MODULES);

    expect(
      Object.keys(MODEL_RUNNERS).filter((name) => !registered.includes(name)),
    ).toEqual([]);
  });

  it("gives a model that is not named the default runner", () => {
    expect(DEFAULT_RUNNER).toBe("RUNNER_2");
    expect(runnerFor("TwoWorkers")).toBe(DEFAULT_RUNNER);
  });

  it("gives a named model its own runner", () => {
    expect(runnerFor("SubscriptionLifecycle")).toBe("RUNNER_8");
  });

  it("names every runner as a RUNNER_<cores> Actions variable", () => {
    for (const runner of [DEFAULT_RUNNER, ...Object.values(MODEL_RUNNERS)]) {
      expect(runner).toMatch(/^RUNNER_\d+$/);
    }
  });

  it("pairs every registered model with its runner, in registry order", () => {
    expect(modelRuns(VERIFICATION_MODULES)).toEqual([
      ...modelNames(VERIFICATION_MODULES).map((model) => ({
        model,
        runner: runnerFor(model),
      })),
      { model: "Translator", runner: DEFAULT_RUNNER },
    ]);
  });
});
