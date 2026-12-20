import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { FormField } from "#shared/rest/field-specs.ts";
import { fieldsToBoxes } from "#templates/fields/record-fields.ts";

describe("fieldsToBoxes select choice feature filter", () => {
  it("hides feature-gated choices when the feature is off while preserving a stored choice on edit", () => {
    const gatedFields = [
      {
        choices: [
          { label: "modifiers.trigger.automatic", value: "automatic" },
          {
            feature: "questions",
            label: "modifiers.trigger.answer",
            value: "answer",
          },
        ],
        default: "automatic",
        key: "trigger",
        kind: "select",
        label: "modifiers.form.trigger",
      },
    ] as const satisfies readonly FormField[];

    const [whenOn] = fieldsToBoxes(gatedFields, undefined, {
      features: { questions: true },
    });
    const [whenOff] = fieldsToBoxes(gatedFields, undefined, {
      features: { questions: false },
    });
    const [whenOffStored] = fieldsToBoxes(gatedFields, undefined, {
      features: { questions: false },
      values: { trigger: "answer" },
    });

    expect(whenOn.options.map((o) => o.value)).toEqual(["automatic", "answer"]);
    expect(whenOff.options.map((o) => o.value)).toEqual(["automatic"]);
    expect(whenOffStored.options.map((o) => o.value)).toEqual([
      "automatic",
      "answer",
    ]);
  });
});
