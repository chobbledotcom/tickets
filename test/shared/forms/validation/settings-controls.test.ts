import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { ensureMessageGroups } from "#i18n";
import { FormParams } from "#shared/form-data.ts";
import type { Field } from "#shared/forms/field.ts";
import { validateForm } from "#shared/forms/validation.ts";

const check = (fields: readonly Field[], data: Record<string, string>) =>
  validateForm(new FormParams(data), fields);

describe("validateForm settings controls", () => {
  beforeAll(() => ensureMessageGroups(["validation"]));

  it("parses checkboxes, visibility, radios, and lenient selects", () => {
    const box: readonly Field[] = [
      { label: "On", name: "on", type: "checkbox" },
    ];
    for (const [data, on] of [
      [{ on: "true" }, true],
      [{ on: "1" }, false],
      [{}, false],
    ] as const) {
      expect(check(box, data)).toEqual({ valid: true, values: { on } });
    }

    const vis: readonly Field[] = [
      { label: "Shown", maxlength: 4, name: "a", type: "text", visible: true },
      {
        label: "Hidden",
        maxlength: 2,
        name: "b",
        type: "text",
        visible: false,
      },
    ];
    expect(check(vis, { a: "ok", b: "too-long" })).toEqual({
      valid: true,
      values: { a: "ok" },
    });

    const radio: Field = {
      invalidMessage: "Pick light or dark.",
      label: "Theme",
      name: "theme",
      options: [
        { label: "Light", value: "light" },
        { label: "Dark", value: "dark" },
      ],
      type: "radio",
    };
    expect(check([radio], { theme: "dark" })).toEqual({
      valid: true,
      values: { theme: "dark" },
    });
    expect(check([radio], {})).toEqual({
      valid: true,
      values: { theme: null },
    });
    expect(check([radio], { theme: "neon" })).toEqual({
      error: "Pick light or dark.",
      valid: false,
    });
    expect(
      check([{ ...radio, required: true, requiredMessage: "Pick one." }], {}),
    ).toEqual({ error: "Pick one.", valid: false });

    const lenient: readonly Field[] = [
      {
        label: "Group",
        name: "g",
        options: [{ label: "A", value: "a" }],
        parse: () => "a",
        type: "select",
      },
    ];
    expect(check(lenient, { g: "bogus" })).toEqual({
      valid: true,
      values: { g: "a" },
    });
    expect(check(lenient, {})).toEqual({ valid: true, values: { g: "a" } });
  });

  it("classifies secrets, reads raw and hidden fields, and orders cap checks", () => {
    const secrets: readonly Field[] = [
      { label: "Key", maxlength: 5, name: "k", secret: true, type: "password" },
      {
        label: "Cert",
        maxlength: 5,
        name: "c",
        secret: true,
        type: "textarea",
      },
    ];
    expect(check(secrets, { c: "", k: MASK_SENTINEL })).toEqual({
      valid: true,
      values: { c: { action: "cleared" }, k: { action: "unchanged" } },
    });
    expect(check(secrets, { c: "pem", k: "  ok  " })).toEqual({
      valid: true,
      values: {
        c: { action: "provided", value: "pem" },
        k: { action: "provided", value: "ok" },
      },
    });
    expect(check(secrets, { k: "123456" })).toEqual({
      error: "Key must be 5 characters or fewer",
      valid: false,
    });

    const longVal = "e".repeat(300);
    expect(
      check(
        [
          { label: "Rate", name: "rate", raw: true, type: "text" },
          { label: "", name: "exp", type: "hidden" },
        ],
        { exp: ` ${longVal} `, rate: " 20 " },
      ),
    ).toEqual({ valid: true, values: { exp: longVal, rate: " 20 " } });

    const ordered: readonly Field[] = [
      {
        invalidMessage: "Bad",
        label: "Provider",
        name: "p",
        options: [{ label: "None", value: "none" }],
        required: true,
        requiredMessage: "Bad",
        type: "select",
      },
      { label: "Key", maxlength: 4, name: "k", secret: true, type: "password" },
    ];
    expect(check(ordered, { k: "12345" })).toEqual({
      error: "Key must be 4 characters or fewer",
      valid: false,
    });

    const custom: readonly Field[] = [
      {
        label: "Code",
        maxlength: 5,
        name: "code",
        type: "text",
        validate: (v) => (v.startsWith("bad") ? "Custom error" : null),
      },
    ];
    expect(check(custom, { code: "bad123" })).toEqual({
      error: "Custom error",
      valid: false,
    });
    expect(check(custom, { code: "ok1234" })).toEqual({
      error: "Code must be 5 characters or fewer",
      valid: false,
    });
  });

  it("checks new secret values and refuses to clear a required secret", () => {
    const fields: readonly Field[] = [
      {
        label: "Key",
        maxlength: 5,
        name: "key",
        required: true,
        requiredMessage: "Keep or replace the key.",
        secret: true,
        type: "password",
        validate: (value) => (value.startsWith("K-") ? null : "Use a K- key."),
      },
    ];
    const clear: Record<string, string>[] = [{}, { key: "  " }];
    for (const data of clear) {
      expect(check(fields, data)).toEqual({
        error: "Keep or replace the key.",
        valid: false,
      });
    }
    expect(check(fields, { key: MASK_SENTINEL })).toEqual({
      valid: true,
      values: { key: { action: "unchanged" } },
    });
    expect(check(fields, { key: "other" })).toEqual({
      error: "Use a K- key.",
      valid: false,
    });
    expect(check(fields, { key: "K-1234" })).toEqual({
      error: "Key must be 5 characters or fewer",
      valid: false,
    });
    expect(check(fields, { key: "K-123" })).toEqual({
      valid: true,
      values: { key: { action: "provided", value: "K-123" } },
    });
  });

  it("enforces minlength on text, password, and provided secrets", () => {
    const fields: readonly Field[] = [
      { label: "Code", minlength: 4, name: "code", type: "text" },
      { label: "Pass", minlength: 4, name: "pass", type: "password" },
      {
        label: "Secret",
        minlength: 4,
        name: "secret",
        secret: true,
        type: "password",
      },
    ];
    expect(check(fields, { code: "abc" })).toEqual({
      error: "Code must be at least 4 characters",
      valid: false,
    });
    expect(check(fields, { pass: "abc" })).toEqual({
      error: "Pass must be at least 4 characters",
      valid: false,
    });
    expect(check(fields, { secret: "abc" })).toEqual({
      error: "Secret must be at least 4 characters",
      valid: false,
    });
    expect(
      check(fields, { code: "", pass: "abcd", secret: MASK_SENTINEL }),
    ).toEqual({
      valid: true,
      values: { code: "", pass: "abcd", secret: { action: "unchanged" } },
    });
    expect(check(fields, { secret: "" })).toEqual({
      valid: true,
      values: { code: "", pass: "", secret: { action: "cleared" } },
    });
    expect(check(fields, { secret: "abcd" })).toEqual({
      valid: true,
      values: {
        code: "",
        pass: "",
        secret: { action: "provided", value: "abcd" },
      },
    });
  });

  it("checks a password as text unless it represents a stored secret", () => {
    const field = { label: "New password", maxlength: 4, name: "password" };
    expect(
      check([{ ...field, type: "password" }], { password: MASK_SENTINEL }),
    ).toEqual({
      error: "New password must be 4 characters or fewer",
      valid: false,
    });
  });

  it("checks the length of composed values, not just their first part", () => {
    const fields: readonly Field[] = [
      {
        label: "Days",
        maxlength: 4,
        name: "days",
        options: [
          { label: "Monday", value: "Mon" },
          { label: "Tuesday", value: "Tue" },
        ],
        type: "checkbox-group",
      },
      { label: "End", maxlength: 10, name: "end", type: "datetime" },
    ];
    const form = new FormParams("days=Mon&days=Tue&endDate=2027-01-01");
    expect(validateForm(form, fields)).toEqual({
      error: "Days must be 4 characters or fewer",
      valid: false,
    });
    expect(check(fields, { endDate: "2027-01-01" })).toEqual({
      error: "End must be 10 characters or fewer",
      valid: false,
    });
  });

  it("enforces email format on non-blank email fields", () => {
    const email: readonly Field[] = [
      { label: "Email", name: "email", type: "email" },
    ];
    expect(check(email, { email: "" })).toEqual({
      valid: true,
      values: { email: "" },
    });
    expect(check(email, { email: "bad" })).toEqual({
      error: "Please enter a valid email address",
      valid: false,
    });
    expect(check(email, { email: "A@B.test" })).toEqual({
      valid: true,
      values: { email: "a@b.test" },
    });
  });
});
