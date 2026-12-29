import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { PerFileFinding } from "#scripts/check-runner.ts";
import {
  findModuleIssues,
  findRegistryIssues,
} from "#scripts/check-tla/rules.ts";
import type { VerificationModule } from "#scripts/verify-models/spec.ts";
import { sampleModelText } from "#test/scripts/verify-models/support/sample-model.ts";

const helper: VerificationModule = {
  context: [],
  kind: "helper",
  module: "Shared",
};
const model: VerificationModule = {
  context: ["scripts/verify-models/models/sealed-order/model.ts"],
  controls: [
    {
      data: async () => "control",
      name: "lost money",
      phase: "initial",
      witnesses: [[{ cash: 0 }]],
    },
  ],
  data: async () => "clean",
  kind: "model",
  module: "Example",
  text: sampleModelText("Example", [["lost money", "initial"]]),
};
const source = (body: string, name = "Shared"): string =>
  `---- MODULE ${name} ----\n${body}\n====\n`;

const rulesOf = (issues: readonly PerFileFinding[]) =>
  issues.map(({ rule }) => rule);

const registryRules = (
  declarations: readonly VerificationModule[],
  files = declarations.map(({ module }) => `verification/${module}.tla`),
) => rulesOf(findRegistryIssues(declarations, files));

const lineRules = (issues: readonly PerFileFinding[]) =>
  issues.map(({ line, rule }) => ({ line, rule }));

describe("maintained model inventory", () => {
  it("refuses unregistered sources and missing declared sources", () => {
    expect(registryRules([helper], ["verification/Unexpected.tla"])).toEqual([
      "missing-module",
      "unregistered-module",
    ]);
  });

  it("refuses duplicate declarations and missing negative controls", () => {
    const noControls = Object.assign({}, model, { controls: [] });
    expect(
      registryRules([helper, helper], ["verification/Shared.tla"]),
    ).toEqual(["duplicate-module"]);
    expect(registryRules([noControls])).toEqual(["missing-control"]);
  });

  it("refuses ambiguous controls without running their producers", () => {
    const fail = (): Promise<string> => {
      throw new Error("A metadata check ran a producer.");
    };
    const ambiguous = Object.assign({}, model, {
      controls: [
        { ...model.controls[0], data: fail, name: "same" },
        {
          data: fail,
          name: "same",
          phase: "step",
          witnesses: [[{ cash: 1 }, { cash: 0 }]],
        },
      ],
      data: fail,
    });
    expect(registryRules([ambiguous])).toEqual(["control-name"]);
  });

  it("reserves the translator job name for generated samples", () => {
    for (const declaration of [helper, model]) {
      expect(registryRules([{ ...declaration, module: "Translator" }])).toEqual(
        ["reserved-module"],
      );
    }
  });

  it("requires evidence for every state in every alternative", () => {
    for (const [phase, witnesses] of [
      ["initial", []],
      ["initial", [[{}]]],
      ["initial", [[{ cash: 1 }, { cash: 0 }]]],
      ["step", [[{ cash: 0 }]]],
      [
        "step",
        [
          [{ cash: 1 }, { cash: 0 }],
          [{}, { cash: 0 }],
        ],
      ],
    ] as const) {
      const invalid = Object.assign({}, model, {
        controls: [{ ...model.controls[0], phase, witnesses }],
      });
      const issues = findRegistryIssues(
        [invalid],
        ["verification/Example.tla"],
      );
      expect(rulesOf(issues)).toEqual(["control-witness"]);
      expect(issues[0]!.problem).toContain("lost money");
    }
  });

  it("refuses duplicate context paths", () => {
    const duplicateContext = {
      ...helper,
      context: [
        "scripts/verify-models/sealed-order.ts",
        "scripts/verify-models/sealed-order.ts",
      ],
    };
    expect(registryRules([duplicateContext])).toEqual(["duplicate-context"]);
  });

  it("refuses a control phase outside initial and step", () => {
    const invalidPhase = Object.assign({}, model, {
      controls: [{ ...model.controls[0], phase: "reachable" }],
    });
    expect(registryRules([invalidPhase])).toEqual(["control-phase"]);
  });

  it("uses the same identifier rules as the emitter", () => {
    for (const module of ["Init", "Safety", "State", "Next", "Advance"]) {
      expect(registryRules([{ ...model, module }])).toEqual(["module-name"]);
    }
    for (const module of ["9Invalid", "_Risk", "Café", "IF", "bound1"]) {
      expect(registryRules([{ ...helper, module }])).toEqual(["module-name"]);
    }
    const module = "ModelRules";
    expect(registryRules([{ ...helper, module }])).toEqual([]);
    expect(registryRules([{ ...model, module }])).toEqual(["module-name"]);
  });

  it("refuses context escapes and checks the same policy for grading", () => {
    for (const path of [
      "../.env",
      "scripts/../secret.ts",
      "/run/secrets/key",
      "src/.private/key.ts",
      "src/customer.db",
    ]) {
      const forbidden = { ...helper, context: [path] };
      expect(registryRules([forbidden])).toEqual(["review-context"]);
      expect(
        rulesOf(
          findModuleIssues(
            "verification/Shared.tla",
            source("Double(n) == n * 2"),
            forbidden,
          ),
        ),
      ).toEqual(["review-context"]);
    }
  });

  it("reports malformed English specifications and mismatched faults as findings", () => {
    const unreadable: VerificationModule = {
      ...model,
      get controls(): never {
        throw new Error("Example.model:4: unknown heading Bad: x.");
      },
    };
    const mismatched: VerificationModule = {
      ...model,
      text: sampleModelText("Example", [["lost money", "step"]]),
    };
    const loadIssues = findRegistryIssues(
      [unreadable],
      ["verification/Example.tla"],
    );
    expect(rulesOf(loadIssues)).toEqual(["model-specification"]);
    expect(loadIssues[0]!.problem).toContain("Example.model:4");

    const faultIssues = findRegistryIssues(
      [mismatched],
      ["verification/Example.tla"],
    );
    expect(rulesOf(faultIssues)).toEqual(["model-specification"]);
    expect(faultIssues[0]!.problem).toContain("Reject the initial state");
  });
});

describe("TLA module policy", () => {
  it("allows pure helpers without fake state-machine obligations", () => {
    expect(
      findModuleIssues(
        "verification/Shared.tla",
        source(
          'Label == "VARIABLES"\n\\* VARIABLES in this comment declare no state.\nDouble(n) == n * 2',
        ),
        helper,
      ),
    ).toEqual([]);
  });

  it("refuses a stateful module registered as a helper", () => {
    const issues = findModuleIssues(
      "verification/Shared.tla",
      source("VARIABLES held\nInit == held = FALSE"),
      helper,
    );
    expect(lineRules(issues)).toEqual([{ line: 2, rule: "stateful-helper" }]);
  });

  it("reports a mismatched module identity at its original source line", () => {
    const issues = findModuleIssues(
      "verification/Example.tla",
      source("Value == 1"),
      model,
    );
    expect(lineRules(issues)).toEqual([{ line: 1, rule: "module-identity" }]);
  });

  it("refuses clone exclusions in comments but not inside string values", () => {
    const issues = findModuleIssues(
      "verification/Shared.tla",
      source('Label == "jscpd:ignore-start"\n(* jscpd:ignore-start *)'),
      helper,
    );
    expect(lineRules(issues)).toEqual([{ line: 3, rule: "clone-ignore" }]);
  });
});
