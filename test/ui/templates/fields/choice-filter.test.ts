import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import type { FormField } from "#shared/rest/field-specs.ts";
import { picklistOptions } from "#templates/fields/picklist-options.ts";
import { fieldsToBoxes } from "#templates/fields/record-fields.ts";

describe("fieldsToBoxes select choice feature filter", () => {
  it("hides feature-gated choices when the feature is off while preserving a stored choice on edit", () => {
    const gatedFields = [
      {
        choices: picklistOptions(
          v.picklist(["automatic", "answer"]),
          (value) => `modifiers.trigger.${value}`,
          (value) => (value === "answer" ? "questions" : undefined),
        ),
        default: "automatic",
        key: "trigger",
        kind: "select",
        label: "modifiers.form.trigger",
      },
    ] as const satisfies readonly FormField[];

    const [unfiltered] = fieldsToBoxes(gatedFields);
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

    expect(unfiltered.options.map((o) => o.value)).toEqual([
      "automatic",
      "answer",
    ]);
    expect(whenOn.options.map((o) => o.value)).toEqual(["automatic", "answer"]);
    expect(whenOff.options.map((o) => o.value)).toEqual(["automatic"]);
    expect(whenOffStored.options.map((o) => o.value)).toEqual([
      "automatic",
      "answer",
    ]);
  });

  it("omits feature metadata when picklistOptions has no featureOf callback", () => {
    const options = picklistOptions(
      v.picklist(["automatic", "code"]),
      (value) => `modifiers.trigger.${value}`,
    );

    expect(options).toEqual([
      { label: "modifiers.trigger.automatic", value: "automatic" },
      { label: "modifiers.trigger.code", value: "code" },
    ]);
  });
});
