import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  attributeOptionForm,
  getAttributeForm,
} from "#templates/fields/attribute.ts";

describe("attribute editor forms", () => {
  it("the name form asks for an attribute name", () => {
    expect(getAttributeForm().fields[0]!.name).toBe("name");
    assertStringIncludes(getAttributeForm().render(), "Attribute name");
    assertStringIncludes(getAttributeForm().render(), "e.g. Difficulty");
  });

  it("the option form asks for option text", () => {
    expect(attributeOptionForm.fields[0]!.name).toBe("text");
    assertStringIncludes(attributeOptionForm.render(), "Option text");
    assertStringIncludes(attributeOptionForm.render(), "e.g. Beginner");
  });
});
