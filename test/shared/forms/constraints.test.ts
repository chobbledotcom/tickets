import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import {
  emailFormatError,
  fieldsMatch,
  formFieldError,
  minLengthError,
} from "#shared/forms/constraints.ts";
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
    expect(formFieldError(formFrom({ fee: "5abc" }), [field])).toBe(
      "Fee is invalid.",
    );
    expect(
      formFieldError(formFrom({ fee: "5abc" }), [
        { ...field, invalidMessage: "" },
      ]),
    ).toBe("");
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

describe("emailFormatError", () => {
  it("refuses invalid email syntax on email fields only", () => {
    const emailField: Field = { label: "Email", name: "e", type: "email" };
    const textField: Field = { label: "Email", name: "e", type: "text" };
    expect(emailFormatError(emailField, "bad")).toBe(
      "Please enter a valid email address",
    );
    expect(emailFormatError(emailField, "a@b.test")).toBeNull();
    expect(emailFormatError(textField, "bad")).toBeNull();
  });
});

describe("fieldsMatch", () => {
  it("accepts matching values and refuses mismatched values with the catalog message", () => {
    const check = fieldsMatch("a", "b", "error.passwords_mismatch");
    expect(check({ a: "secret", b: "secret" })).toBeNull();
    expect(check({ a: "secret", b: "other" })).toBe("Passwords do not match");
  });
});
