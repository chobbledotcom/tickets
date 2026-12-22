import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  findModuleIssues,
  findRegistryIssues,
} from "#scripts/check-tla/rules.ts";
import type { VerificationModule } from "#scripts/verify-models/spec.ts";

const helper: VerificationModule = {
  context: [],
  kind: "helper",
  module: "Shared",
};
const model: VerificationModule = {
  context: ["scripts/verify-models/sealed-order.ts"],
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
};
const source = (body: string, name = "Shared"): string =>
  `---- MODULE ${name} ----\n${body}\n====\n`;

describe("maintained model inventory", () => {
  it("refuses unregistered sources and missing declared sources", () => {
    const issues = findRegistryIssues(
      [helper],
      ["verification/Unexpected.tla"],
    );
    expect(issues.map((issue) => issue.rule)).toEqual([
      "missing-module",
      "unregistered-module",
    ]);
  });

  it("refuses duplicate declarations and missing negative controls", () => {
    const noControls = Object.assign({}, model, { controls: [] });
    expect(
      findRegistryIssues([helper, helper], ["verification/Shared.tla"]).map(
        (issue) => issue.rule,
      ),
    ).toEqual(["duplicate-module"]);
    expect(
      findRegistryIssues([noControls], ["verification/Example.tla"]).map(
        (issue) => issue.rule,
      ),
    ).toEqual(["missing-control"]);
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
    expect(
      findRegistryIssues([ambiguous], ["verification/Example.tla"]).map(
        (issue) => issue.rule,
      ),
    ).toEqual(["control-name"]);
  });

  it("reserves the translator job name for generated samples", () => {
    for (const declaration of [helper, model]) {
      const issues = findRegistryIssues(
        [{ ...declaration, module: "Translator" }],
        ["verification/Translator.tla"],
      );
      expect(issues.map(({ rule }) => rule)).toEqual(["reserved-module"]);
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
      expect(issues.map(({ rule }) => rule)).toEqual(["control-witness"]);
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
    expect(
      findRegistryIssues([duplicateContext], ["verification/Shared.tla"]).map(
        (issue) => issue.rule,
      ),
    ).toEqual(["duplicate-context"]);
  });

  it("refuses a control phase outside initial and step", () => {
    const invalidPhase = Object.assign({}, model, {
      controls: [{ ...model.controls[0], phase: "reachable" }],
    });
    expect(
      findRegistryIssues([invalidPhase], ["verification/Example.tla"]).map(
        (issue) => issue.rule,
      ),
    ).toEqual(["control-phase"]);
  });

  it("uses the same identifier rules as the emitter", () => {
    for (const module of ["Init", "Safety", "State", "Next", "Advance"]) {
      const issues = findRegistryIssues(
        [{ ...model, module }],
        [`verification/${module}.tla`],
      );
      expect(issues.map(({ rule }) => rule)).toEqual(["module-name"]);
    }
    for (const module of ["9Invalid", "_Risk", "Café", "IF", "bound1"]) {
      const invalid = { ...helper, module };
      const issues = findRegistryIssues(
        [invalid],
        [`verification/${module}.tla`],
      );
      expect(issues.map(({ rule }) => rule)).toEqual(["module-name"]);
    }
    const module = "ModelRules";
    expect(
      findRegistryIssues(
        [{ ...helper, module }],
        [`verification/${module}.tla`],
      ),
    ).toEqual([]);
    expect(
      findRegistryIssues(
        [{ ...model, module }],
        [`verification/${module}.tla`],
      ).map(({ rule }) => rule),
    ).toEqual(["module-name"]);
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
      expect(
        findRegistryIssues([forbidden], ["verification/Shared.tla"]).map(
          (issue) => issue.rule,
        ),
      ).toEqual(["review-context"]);
      expect(
        findModuleIssues(
          "verification/Shared.tla",
          source("Double(n) == n * 2"),
          forbidden,
        ).map((issue) => issue.rule),
      ).toEqual(["review-context"]);
    }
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
    expect(
      issues.map((issue) => ({ line: issue.line, rule: issue.rule })),
    ).toEqual([{ line: 2, rule: "stateful-helper" }]);
  });

  it("reports a mismatched module identity at its original source line", () => {
    const issues = findModuleIssues(
      "verification/Example.tla",
      source("Value == 1"),
      model,
    );
    expect(
      issues.map((issue) => ({ line: issue.line, rule: issue.rule })),
    ).toEqual([{ line: 1, rule: "module-identity" }]);
  });

  it("refuses clone exclusions in comments but not inside string values", () => {
    const issues = findModuleIssues(
      "verification/Shared.tla",
      source('Label == "jscpd:ignore-start"\n(* jscpd:ignore-start *)'),
      helper,
    );
    expect(
      issues.map((issue) => ({ line: issue.line, rule: issue.rule })),
    ).toEqual([{ line: 3, rule: "clone-ignore" }]);
  });
});
