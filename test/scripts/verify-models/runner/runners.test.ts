import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  modelFrom,
  VERIFICATION_MODULES,
} from "#scripts/verify-models/registry.ts";
import {
  DEFAULT_RUNNER,
  MODEL_RUNNERS,
  runnerFor,
  verificationCommand,
} from "#scripts/verify-models/runner/runners.ts";
import type { VerificationModule } from "#scripts/verify-models/spec.ts";
import { sampleModelText } from "#test/scripts/verify-models/support/sample-model.ts";
import { checkJobs, modelWith, plannedIn } from "./jobs-fixture.ts";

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

describe("model selection", () => {
  const helper: VerificationModule = {
    context: [],
    kind: "helper",
    module: "SharedRules",
  };
  const first = modelWith("First", () => Promise.resolve("clean"), [
    () => Promise.resolve("corrupt"),
  ]);
  const second = modelWith("Second", () => Promise.resolve("clean"), [
    () => Promise.resolve("corrupt"),
  ]);
  const modules = [helper, first, second];

  it("lists metadata without a specification but will not plan or load unchecked facts", async () => {
    const unavailable = modelFrom(
      async () => {
        throw new Error("The producer ran before validation.");
      },
      {
        compiler: "finite",
        context: [],
        controls: [["bad price", "initial", "wrong", [[{ price: -1 }]]]],
        data: "clean",
        module: "AbsentSpecification",
        trace: {},
      },
      () => {
        throw new Error("Expected a missing file.");
      },
    );
    const listing = verificationCommand([unavailable], "/models", ["--list"]);
    expect(listing).toMatchObject({
      kind: "list",
      runs: [{ model: "AbsentSpecification" }, { model: "Translator" }],
    });
    const [job] = checkJobs([unavailable]);
    expect(() => job!.checks("/work")).toThrow(/AbsentSpecification\.model/);
    await expect(unavailable.data()).rejects.toThrow(
      /AbsentSpecification\.model/,
    );
  });

  it("runs precisely the listed jobs together or one at a time", () => {
    const all = checkJobs(modules);
    const names = all.map(({ model }) => model);
    expect(names).toEqual(["First", "Second", "Translator"]);
    const list = verificationCommand(modules, "/sources", ["--list"]);
    if (list.kind !== "list") throw new Error("Expected the job list.");
    expect(list.runs.map(({ model }) => model)).toEqual(names);
    const plan = verificationCommand(modules, "/sources", ["--plan"]);
    if (plan.kind !== "plan") throw new Error("Expected the plan jobs.");
    expect(plan.jobs.map(({ model }) => model)).toEqual(names);
    for (const job of all) {
      const selected = checkJobs(modules, "--model", job.model);
      expect(selected.map(({ model }) => model)).toEqual([job.model]);
      expect(selected.flatMap((one) => one.checks("/work"))).toEqual(
        job.checks("/work"),
      );
    }
  });

  it("plans the two states of a step control without reading the facts", () => {
    const entry = {
      context: [],
      controls: [
        {
          data: firstData,
          name: "lost cash",
          phase: "step",
          witnesses: [[{ cash: 1 }, { cash: 0 }]],
        },
      ],
      data: firstData,
      kind: "model",
      module: "Payments",
      text: sampleModelText("Payments", [["lost cash", "step"]]),
    } as const;
    function firstData(): Promise<string> {
      throw new Error("The plan ran a producer.");
    }
    const checks = checkJobs([entry], "--model", "Payments").flatMap((job) =>
      job.checks("/work"),
    );
    expect(checks).toEqual(
      plannedIn("/work", [
        ["Payments", "initial", "proof", "initial"],
        ["Payments", "step", "proof", "step"],
        ["Payments", "control-1", "control", "step", "lost cash"],
      ]),
    );
  });

  it("rejects a translator name collision before listing or selecting jobs", () => {
    const collision = [...modules, { ...first, module: "Translator" }];
    for (const args of [[], ["--list"], ["--model", "Translator"]]) {
      expect(() => verificationCommand(collision, "/sources", args)).toThrow(
        "Translator is reserved for the translator checks.",
      );
    }
  });

  it("rejects incomplete or ambiguous commands", () => {
    for (const args of [
      ["--prepare"],
      ["--prepare", "First"],
      ["--prepare", "First", "/work", "Second"],
      ["--model"],
      ["--list", "Second"],
      ["--plan", "First"],
      ["--model", "First", "Second"],
      ["--all"],
    ]) {
      expect(() => verificationCommand(modules, "/sources", args)).toThrow(
        "Usage:",
      );
    }
  });

  it("rejects a name that no model has", () => {
    expect(() => checkJobs(modules, "--model", "SharedRules")).toThrow(
      "No registered model has the name SharedRules.",
    );
  });
});
