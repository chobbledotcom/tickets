import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { formFieldError } from "#shared/forms/constraints.ts";
import type { Field } from "#shared/forms/field.ts";
import { formFrom } from "#test-utils/settings-handlers.ts";

describe("formFieldError", () => {
  for (const [type, maxlength] of [
    ["text", 250],
    ["textarea", 10240],
    ["password", 250],
  ] as const) {
    it(`accepts the exact ${type} boundary`, () => {
      const field: Field = { label: "Value", maxlength, name: "value", type };
      expect(
        formFieldError(formFrom({ value: "x".repeat(maxlength) }), [field]),
      ).toBeNull();
      expect(
        formFieldError(formFrom({ value: "x".repeat(maxlength + 1) }), [field]),
      ).toBe(`Value must be ${maxlength} characters or fewer`);
    });
  }

  it("does not cap a current password", () => {
    expect(
      formFieldError(formFrom({ password: "x".repeat(1000) }), [
        { label: "Password", name: "password", type: "password" },
      ]),
    ).toBeNull();
  });

  it("leaves stored masked secrets unchanged", () => {
    expect(
      formFieldError(formFrom({ key: MASK_SENTINEL }), [
        { label: "Key", maxlength: 1, name: "key", type: "password" },
      ]),
    ).toBeNull();
  });

  it("applies the text limit to the mask unless the field is secret", () => {
    const form = formFrom({ key: MASK_SENTINEL });
    const field: Field = {
      label: "Key",
      maxlength: 5,
      name: "key",
      type: "text",
    };
    expect(formFieldError(form, [field])).toBe(
      "Key must be 5 characters or fewer",
    );
    expect(formFieldError(form, [{ ...field, secret: true }])).toBeNull();
  });

  it("refuses a number outside the field's declared range", () => {
    const field: Field = {
      label: "Fee",
      max: 10,
      min: 0,
      name: "fee",
      type: "number",
    };
    expect(formFieldError(formFrom({ fee: "1e3" }), [field])).toBe(
      "Fee must be 10 or fewer",
    );
    expect(formFieldError(formFrom({ fee: "-1" }), [field])).toBe(
      "Fee must be 0 or greater",
    );
    expect(formFieldError(formFrom({ fee: "0.1" }), [field])).toBeNull();
  });

  it("refuses a value the declared number type turns down", () => {
    const field: Field = { label: "Fee", name: "fee", type: "number" };
    for (const fee of ["5abc", MASK_SENTINEL]) {
      expect(formFieldError(formFrom({ fee }), [field])).toBe(
        "Fee is invalid.",
      );
    }
  });

  it("counts surrounding spaces toward maxlength on a raw field", () => {
    const field: Field = {
      label: "Password",
      maxlength: 8,
      name: "password",
      raw: true,
      type: "password",
    };
    expect(formFieldError(formFrom({ password: " 1234567 " }), [field])).toBe(
      "Password must be 8 characters or fewer",
    );
    expect(
      formFieldError(formFrom({ password: " 123456 " }), [field]),
    ).toBeNull();
  });

  it("does not cap a lookup field by the input limit", () => {
    expect(
      formFieldError(formFrom({ identifier: "x".repeat(1_000) }), [
        {
          label: "Identifier",
          lookup: true,
          name: "identifier",
          type: "text",
        },
      ]),
    ).toBeNull();
  });

  it("leaves a blank number field to the caller", () => {
    const field: Field = {
      label: "Fee",
      max: 10,
      min: 0,
      name: "fee",
      type: "number",
    };
    expect(formFieldError(formFrom({ fee: "" }), [field])).toBeNull();
  });
});
