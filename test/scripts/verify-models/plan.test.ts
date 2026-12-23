import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { ModelCheck } from "#scripts/verify-models/jobs.ts";
import { uncachedModelRuns } from "#scripts/verify-models/plan.ts";
import type { PassStore } from "#scripts/verify-models/run.ts";
import type { VerificationModule } from "#scripts/verify-models/spec.ts";

const modelModule = (name: string): VerificationModule => ({
  context: [],
  controls: [
    {
      data: () => Promise.resolve("corrupt"),
      name: "broken",
      phase: "initial",
    },
  ],
  data: () => Promise.resolve("clean"),
  kind: "model",
  module: name,
});

const proofCheck = (module: string, phase: "initial" | "step"): ModelCheck => ({
  directory: `/work/${module}/${phase}`,
  kind: "proof",
  module,
  phase,
});

const storeKnowing = (knownDirs: ReadonlySet<string>): PassStore => ({
  known: (check) => Promise.resolve(knownDirs.has(check.directory)),
  record: () => Promise.resolve(),
});

describe("uncached model run planner", () => {
  const modules: readonly VerificationModule[] = [
    { context: [], kind: "helper", module: "SharedRules" },
    modelModule("First"),
    modelModule("SubscriptionLifecycle"),
    modelModule("Empty"),
  ];

  it("returns an empty list when every check is already in the pass store", async () => {
    const checks = [
      proofCheck("First", "initial"),
      proofCheck("SubscriptionLifecycle", "initial"),
    ];
    const store = storeKnowing(new Set(checks.map((check) => check.directory)));

    expect(await uncachedModelRuns(modules, checks, store)).toEqual([]);
  });

  it("returns only models with a missing check, preserving registry order and runners", async () => {
    const checks = [
      proofCheck("First", "initial"),
      proofCheck("First", "step"),
      proofCheck("SubscriptionLifecycle", "initial"),
      proofCheck("SubscriptionLifecycle", "step"),
    ];
    // First has its initial pass cached but misses step; SubscriptionLifecycle
    // misses initial; Empty has no planned checks at all.
    const store = storeKnowing(new Set(["/work/First/initial"]));

    expect(await uncachedModelRuns(modules, checks, store)).toEqual([
      { model: "First", runner: "RUNNER_2" },
      { model: "SubscriptionLifecycle", runner: "RUNNER_8" },
    ]);
  });
});
