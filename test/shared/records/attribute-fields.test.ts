import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { ATTRIBUTE_FIELDS } from "#shared/records/attribute-fields.ts";

describe("the attribute fields", () => {
  test("hold the one name field, labelled for its length refusal", () => {
    expect(ATTRIBUTE_FIELDS).toEqual([
      { key: "name", kind: "name", label: "common.name" },
    ]);
  });
});
