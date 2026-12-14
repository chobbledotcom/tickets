import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { ensureMessageGroups } from "#i18n";
import { FormParams } from "#shared/form-data.ts";
import type { Field } from "#shared/forms/field.ts";
import { validateForm } from "#shared/forms/validation.ts";

describe("validateForm settings controls", () => {
  beforeAll(() => ensureMessageGroups(["validation"]));

  it("parses single checkbox fields as true only when posted as true", () => {
    const fields: readonly Field[] = [
      { label: "Enabled", name: "enabled", type: "checkbox" },
    ];
    expect(validateForm(new FormParams({ enabled: "true" }), fields)).toEqual({
      valid: true,
      values: { enabled: true },
    });
    expect(validateForm(new FormParams({ enabled: "1" }), fields)).toEqual({
      valid: true,
      values: { enabled: false },
    });
    expect(validateForm(new FormParams({}), fields)).toEqual({
      valid: true,
      values: { enabled: false },
    });
  });

  it("validates visible fields and skips fields with visible: false", () => {
    const fields: readonly Field[] = [
      {
        label: "Shown",
        maxlength: 4,
        name: "shown",
        type: "text",
        visible: true,
      },
      {
        label: "Hidden",
        maxlength: 2,
        name: "hidden",
        type: "text",
        visible: false,
      },
    ];
    expect(
      validateForm(new FormParams({ hidden: "too-long", shown: "ok" }), fields),
    ).toEqual({ valid: true, values: { shown: "ok" } });
  });

  it("validates radio fields strictly, including optional and required blanks", () => {
    const optionalRadio: readonly Field[] = [
      {
        invalidMessage: "Pick light or dark.",
        label: "Theme",
        name: "theme",
        options: [
          { label: "Light", value: "light" },
          { label: "Dark", value: "dark" },
        ],
        type: "radio",
      },
    ];
    expect(
      validateForm(new FormParams({ theme: "dark" }), optionalRadio),
    ).toEqual({ valid: true, values: { theme: "dark" } });
    expect(validateForm(new FormParams({}), optionalRadio)).toEqual({
      valid: true,
      values: { theme: null },
    });
    expect(
      validateForm(new FormParams({ theme: "neon" }), optionalRadio),
    ).toEqual({ error: "Pick light or dark.", valid: false });

    const requiredRadio: readonly Field[] = [
      {
        ...optionalRadio[0],
        required: true,
        requiredMessage: "Pick light or dark.",
      } as Field,
    ];
    expect(validateForm(new FormParams({}), requiredRadio)).toEqual({
      error: "Pick light or dark.",
      valid: false,
    });
  });

  it("lets allowUnknown select fields pass unknown and empty values through", () => {
    const fields: readonly Field[] = [
      {
        allowUnknown: true,
        label: "Group by",
        name: "groupBy",
        options: [{ label: "Attendees", value: "attendees" }],
        type: "select",
      },
    ];
    expect(validateForm(new FormParams({ groupBy: "bogus" }), fields)).toEqual({
      valid: true,
      values: { groupBy: "bogus" },
    });
    expect(validateForm(new FormParams({}), fields)).toEqual({
      valid: true,
      values: { groupBy: "" },
    });
  });

  it("classifies secret fields and bypasses length caps for the mask sentinel", () => {
    const fields: readonly Field[] = [
      {
        label: "API key",
        maxlength: 5,
        name: "apiKey",
        secret: true,
        type: "password",
      },
      {
        label: "Cert",
        maxlength: 5,
        name: "cert",
        secret: true,
        type: "textarea",
      },
    ];
    expect(
      validateForm(new FormParams({ apiKey: MASK_SENTINEL, cert: "" }), fields),
    ).toEqual({
      valid: true,
      values: {
        apiKey: { action: "unchanged" },
        cert: { action: "cleared" },
      },
    });
    expect(
      validateForm(new FormParams({ apiKey: "  ok  ", cert: "pem" }), fields),
    ).toEqual({
      valid: true,
      values: {
        apiKey: { action: "provided", value: "ok" },
        cert: { action: "provided", value: "pem" },
      },
    });
    expect(validateForm(new FormParams({ apiKey: "123456" }), fields)).toEqual({
      error: "API key must be 5 characters or fewer",
      valid: false,
    });
  });

  it("reads raw inputs verbatim and leaves hidden inputs uncapped", () => {
    const fields: readonly Field[] = [
      { label: "Rate", name: "rate", raw: true, type: "text" },
      { label: "", name: "expected", type: "hidden" },
    ];
    const longExpected = "e".repeat(300);
    expect(
      validateForm(
        new FormParams({ expected: ` ${longExpected} `, rate: " 20 " }),
        fields,
      ),
    ).toEqual({
      valid: true,
      values: { expected: longExpected, rate: " 20 " },
    });
  });

  it("rejects an oversized field before checking missing earlier fields", () => {
    const fields: readonly Field[] = [
      {
        invalidMessage: "Bad provider",
        label: "Provider",
        name: "provider",
        options: [{ label: "None", value: "none" }],
        required: true,
        requiredMessage: "Bad provider",
        type: "select",
      },
      {
        label: "Key",
        maxlength: 4,
        name: "key",
        secret: true,
        type: "password",
      },
    ];
    expect(validateForm(new FormParams({ key: "12345" }), fields)).toEqual({
      error: "Key must be 4 characters or fewer",
      valid: false,
    });
  });

  it("lets a field validator report its own error before falling back to maxlength", () => {
    const fields: readonly Field[] = [
      {
        label: "Code",
        maxlength: 5,
        name: "code",
        type: "text",
        validate: (v) => (v.startsWith("bad") ? "Custom error" : null),
      },
    ];
    expect(validateForm(new FormParams({ code: "bad123" }), fields)).toEqual({
      error: "Custom error",
      valid: false,
    });
    expect(validateForm(new FormParams({ code: "ok1234" }), fields)).toEqual({
      error: "Code must be 5 characters or fewer",
      valid: false,
    });
  });
});
