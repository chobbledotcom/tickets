import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import {
  fieldsMatch,
  formFieldError,
  minLengthError,
} from "#shared/forms/constraints.ts";
import type { Field } from "#shared/forms/field.ts";
import { formFrom } from "#test-utils/settings-handlers.ts";

describe("formFieldError", () => {
  for (const control of [
    { maxlength: 250, type: "text" },
    { maxlength: 10240, type: "textarea" },
    { maxlength: 250, type: "password" },
  ] as const) {
    it(`accepts the exact ${control.type} boundary`, () => {
      const { maxlength } = control;
      const field: Field = { ...control, label: "Value", name: "value" };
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

  it("only treats the mask as unchanged for passwords and secrets", () => {
    const form = formFrom({ key: MASK_SENTINEL });
    const key = { label: "Key", maxlength: 5, name: "key" };
    expect(formFieldError(form, [{ ...key, type: "password" }])).toBeNull();
    expect(
      formFieldError(form, [{ ...key, secret: true, type: "textarea" }]),
    ).toBeNull();
    expect(formFieldError(form, [{ ...key, type: "text" }])).toBe(
      "Key must be 5 characters or fewer",
    );
  });
});

describe("minLengthError", () => {
  it("refuses a value shorter than minlength using the field label", () => {
    const plain: Field = {
      label: "Passphrase",
      minlength: 4,
      name: "p",
      type: "password",
    };
    expect(minLengthError(plain, "abc")).toBe(
      "Passphrase must be at least 4 characters",
    );
    expect(minLengthError(plain, "abcd")).toBeNull();
    expect(
      minLengthError({ label: "Passphrase", name: "p", type: "password" }, "a"),
    ).toBeNull();
  });
});

describe("fieldsMatch", () => {
  it("accepts matching values and refuses mismatched values with the catalog message", () => {
    const check = fieldsMatch("a", "b", "error.passwords_mismatch");
    expect(check({ a: "secret", b: "secret" })).toBeNull();
    expect(check({ a: "secret", b: "other" })).toBe("Passwords do not match");
  });
});
