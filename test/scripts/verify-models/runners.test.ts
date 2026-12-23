import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { VERIFICATION_MODULES } from "#scripts/verify-models/registry.ts";
import {
  DEFAULT_RUNNER,
  MODEL_RUNNERS,
  runnerFor,
  verificationCommand,
} from "#scripts/verify-models/runners.ts";

describe("model runners", () => {
  it("names only registered models, so a rename cannot leave a stale entry", () => {
    const registered: readonly string[] = VERIFICATION_MODULES.filter(
      (entry) => entry.kind === "model",
    ).map((entry) => entry.module);

    expect(
      Object.keys(MODEL_RUNNERS).filter((name) => !registered.includes(name)),
    ).toEqual([]);
  });

  it("gives a model that is not named the default runner", () => {
    expect(DEFAULT_RUNNER).toBe("RUNNER_2");
    expect(runnerFor("TwoWorkers")).toBe(DEFAULT_RUNNER);
    expect(runnerFor("constructor")).toBe(DEFAULT_RUNNER);
    expect(runnerFor("toString")).toBe(DEFAULT_RUNNER);
    expect(runnerFor("__proto__")).toBe(DEFAULT_RUNNER);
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
    expect(
      verificationCommand(VERIFICATION_MODULES, "/sources", ["--list"]),
    ).toEqual({
      kind: "list",
      runs: [
        { model: "SealedOrder", runner: "RUNNER_2" },
        { model: "TwoWorkers", runner: "RUNNER_2" },
        { model: "NotificationFlagLease", runner: "RUNNER_2" },
        { model: "SubscriptionLifecycle", runner: "RUNNER_8" },
        { model: "Translator", runner: "RUNNER_2" },
      ],
    });
  });
});
