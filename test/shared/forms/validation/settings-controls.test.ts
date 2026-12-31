import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { ensureMessageGroups } from "#i18n";
import { FormParams } from "#shared/forms/data.ts";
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

  it("checks a replacement secret but keeps the saved value for a mask", () => {
    const fields: Field[] = [
      {
        label: "Key",
        maxlength: 5,
        name: "key",
        required: true,
        requiredMessage: "Enter the key.",
        secret: true,
        type: "password",
        validate: (value) => (value.startsWith("sk_") ? null : "Bad key."),
      },
    ];
    for (const [key, error] of [
      ["  ", "Enter the key."],
      ["wrong", "Bad key."],
      ["sk_123", "Key must be 5 characters or fewer"],
    ] as const) {
      expect(check(fields, { key })).toEqual({ error, valid: false });
    }
    expect(check(fields, { key: MASK_SENTINEL })).toEqual({
      valid: true,
      values: { key: { action: "unchanged" } },
    });
    expect(check(fields, { key: " sk_12 " })).toEqual({
      valid: true,
      values: { key: { action: "provided", value: "sk_12" } },
    });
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
});
