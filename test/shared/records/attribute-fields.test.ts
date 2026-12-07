import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { ATTRIBUTE_FIELDS } from "#shared/records/attribute-fields.ts";

describe("the attribute fields", () => {
  it("hold the name field, labelled for its length refusal, and the scope choice", () => {
    expect(ATTRIBUTE_FIELDS).toEqual([
      {
        key: "name",
        kind: "name",
        label: "attributes.name_label",
        placeholder: "attributes.name_placeholder",
      },
      {
        choices: ["listing", "stock", "location", "all"].map((value) => ({
          label: `attributes.scope.${value}`,
          value,
        })),
        default: "listing",
        hint: "attributes.scope_hint",
        invalidMessageKey: "attributes.scope_invalid",
        key: "scope",
        kind: "select",
        label: "attributes.scope_label",
      },
    ]);
  });
});
