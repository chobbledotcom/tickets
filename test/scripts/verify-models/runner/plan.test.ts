import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type {
  ModelCheck,
  VerificationJob,
} from "#scripts/verify-models/runner/jobs.ts";
import { uncachedModelRuns } from "#scripts/verify-models/runner/plan.ts";
import type { PassStore } from "#scripts/verify-models/runner/run.ts";

const proofCheck = (module: string, phase: "initial" | "step"): ModelCheck => ({
  directory: `/work/${module}/${phase}`,
  kind: "proof",
  module,
  phase,
});

const jobWith = (
  model: string,
  checks: readonly ModelCheck[],
): VerificationJob => ({
  checks: () => [...checks],
  model,
  prepare: () => Promise.resolve(),
});

const storeKnowing =
  (knownDirs: ReadonlySet<string>): PassStore =>
  (check) =>
    Promise.resolve(
      knownDirs.has(check.directory) ? "known" : () => Promise.resolve(),
    );

describe("uncached model run planner", () => {
  const jobs: readonly VerificationJob[] = [
    jobWith("First", [
      proofCheck("First", "initial"),
      proofCheck("First", "step"),
    ]),
    jobWith("SubscriptionLifecycle", [
      proofCheck("SubscriptionLifecycle", "initial"),
      proofCheck("SubscriptionLifecycle", "step"),
    ]),
    jobWith("Empty", []),
    jobWith("Translator", [proofCheck("FiniteSample", "initial")]),
  ];

  it("returns an empty list when every check is already in the pass store", async () => {
    const known = new Set(
      jobs.flatMap((job) =>
        job.checks("/work").map((check) => check.directory),
      ),
    );

    expect(await uncachedModelRuns(jobs, "/work", storeKnowing(known))).toEqual(
      [],
    );
  });

  it("returns only jobs with a missing check, preserving order and runners", async () => {
    // First has its initial pass cached but misses step; SubscriptionLifecycle
    // misses both checks; Empty has no checks; Translator uses sub-module names.
    const store = storeKnowing(new Set(["/work/First/initial"]));

    expect(await uncachedModelRuns(jobs, "/work", store)).toEqual([
      { model: "First", runner: "RUNNER_2" },
      { model: "SubscriptionLifecycle", runner: "RUNNER_8" },
      { model: "Translator", runner: "RUNNER_2" },
    ]);
  });
});
