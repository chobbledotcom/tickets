/** Direct tests for forms/field.ts — the option guards that stand between an
 *  authored field list and a form that cannot render or parse. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  definedProperties,
  effectiveMaxLength,
  hiddenField,
  requireCheckboxOptions,
  requireChoiceOptions,
  requiredPositiveIntField,
  requiredTextField,
  valueOptions,
} from "#shared/forms/field.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";

describe("requireChoiceOptions", () => {
  it("keeps the options as authored", () => {
    const options = [{ label: "Pay", value: "pay" }];
    expect(requireChoiceOptions("Action", options)).toEqual([
      { label: "Pay", value: "pay" },
    ]);
  });

  it("refuses a select with no options at all", () => {
    expect(() => requireChoiceOptions("Action", [])).toThrow(
      "Action must define at least one option",
    );
  });
});

describe("requireCheckboxOptions", () => {
  it("keeps trimmed, non-empty, comma-free values", () => {
    const options = [{ label: "Tags", value: "vip" }];
    expect(requireCheckboxOptions("Tags", options)).toEqual([
      { label: "Tags", value: "vip" },
    ]);
  });

  it("refuses a value with a comma, so one value cannot split into two", () => {
    const options = [{ label: "Tags", value: "a,b" }];
    expect(() => requireCheckboxOptions("Tags", options)).toThrow(
      "Tags checkbox option values must be trimmed, non-empty, and contain no commas",
    );
  });

  it("refuses a later option that fails, not only the first", () => {
    const options = [
      { label: "Tags", value: "vip" },
      { label: "Tags", value: "a,b" },
    ];
    expect(() => requireCheckboxOptions("Tags", options)).toThrow(
      "Tags checkbox option values must be trimmed, non-empty, and contain no commas",
    );
  });

  it("refuses an untrimmed value, so the posted value matches the authored one", () => {
    const options = [{ label: "Tags", value: " vip" }];
    expect(() => requireCheckboxOptions("Tags", options)).toThrow(
      "Tags checkbox option values must be trimmed, non-empty, and contain no commas",
    );
  });

  it("refuses an empty value", () => {
    const options = [{ label: "Tags", value: "" }];
    expect(() => requireCheckboxOptions("Tags", options)).toThrow(
      "Tags checkbox option values must be trimmed, non-empty, and contain no commas",
    );
  });
});

describe("effectiveMaxLength", () => {
  for (const type of ["text", "email", "url"] as const) {
    it(`defaults a ${type} input to the input length`, () => {
      expect(effectiveMaxLength({ label: "X", name: "x", type })).toBe(
        MAX_INPUT_LENGTH,
      );
    });
  }

  it("leaves a password uncapped so existing credentials can be entered", () => {
    // A site created before the cap let an owner set any password length, so
    // capping the login/current-password controls would lock that owner out.
    // Fields that choose a NEW password declare their own maxlength instead.
    expect(
      effectiveMaxLength({
        label: "Password",
        name: "password",
        type: "password",
      }),
    ).toBe(undefined);
  });

  it("defaults a textarea to the textarea length", () => {
    expect(
      effectiveMaxLength({ label: "X", name: "x", type: "textarea" }),
    ).toBe(MAX_TEXTAREA_LENGTH);
  });

  it("keeps a declared limit on every kind of field", () => {
    expect(
      effectiveMaxLength({ label: "X", maxlength: 9, name: "x", type: "text" }),
    ).toBe(9);
    expect(
      effectiveMaxLength({
        label: "X",
        maxlength: 9,
        name: "x",
        type: "textarea",
      }),
    ).toBe(9);
  });

  it("bounds a declared input limit by the fixed maximum", () => {
    expect(
      effectiveMaxLength({
        label: "X",
        maxlength: 500,
        name: "x",
        type: "text",
      }),
    ).toBe(250);
  });

  it("preserves the explicit email template textarea maximum", () => {
    expect(
      effectiveMaxLength({
        label: "X",
        maxlength: 51_200,
        name: "x",
        type: "textarea",
      }),
    ).toBe(51_200);
  });

  it("keeps a declared limit of zero rather than swapping in the default", () => {
    expect(
      effectiveMaxLength({ label: "X", maxlength: 0, name: "x", type: "text" }),
    ).toBe(0);
    expect(
      effectiveMaxLength({
        label: "X",
        maxlength: 0,
        name: "x",
        type: "textarea",
      }),
    ).toBe(0);
  });

  it("leaves a parsed input without its own limit uncapped", () => {
    expect(
      effectiveMaxLength({ label: "Qty", name: "qty", type: "number" }),
    ).toBe(undefined);
  });
});

describe("definedProperties", () => {
  it("omits undefined values and preserves defined ones including zero and false", () => {
    expect(
      definedProperties({ max: undefined, min: 0, required: false }),
    ).toEqual({ min: 0, required: false });
  });
});

describe("field builders", () => {
  it("builds hidden and required text fields", () => {
    expect(hiddenField("action")).toEqual({
      label: "",
      name: "action",
      type: "hidden",
    });
    expect(hiddenField("id", { required: true })).toEqual({
      label: "",
      name: "id",
      required: true,
      type: "hidden",
    });
    expect(requiredTextField("title", "Title", "Title required")).toEqual({
      label: "Title",
      name: "title",
      required: true,
      requiredMessage: "Title required",
      type: "text",
    });
    expect(valueOptions(["a", "b"])).toEqual([
      { label: "a", value: "a" },
      { label: "b", value: "b" },
    ]);
    const idField = requiredPositiveIntField("listing", "Invalid id");
    expect(idField.name).toBe("listing");
    expect(idField.type).toBe("hidden");
    expect(idField.required).toBe(true);
    expect(idField.invalidMessage).toBe("Invalid id");
    expect(idField.requiredMessage).toBe("Invalid id");
    expect(idField.parse("42")).toBe(42);
    expect(idField.parse("0")).toBe(null);
  });
});
