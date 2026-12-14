import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FormParams } from "#shared/form-data.ts";
import { defineForm } from "#shared/forms/definition.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { testWithSetting } from "#test-utils/settings.ts";

describe("defineForm", () => {
  testWithSetting(
    "renders money fields with the active currency precision",
    { currency: "KWD" },
    () => {
      const form = defineForm({
        fields: [
          {
            label: "Amount",
            min: 0,
            name: "amount",
            required: true,
            type: "money",
          },
        ] as const,
      });

      const html = form.render({ amount: "1.005" });
      expectIncludesAll(html, [
        'type="number"',
        'inputmode="decimal"',
        'step="0.001"',
        'value="1.005"',
      ]);
    },
  );

  testWithSetting(
    "renders optional money fields with an explicit id",
    { currency: "GBP" },
    () => {
      const form = defineForm({
        fields: [
          {
            id: "refund-amount",
            label: "Amount",
            name: "amount",
            type: "money",
          },
        ] as const,
      });

      const html = form.render();
      expectIncludesAll(html, ['id="refund-amount"', 'step="0.01"']);
      assert(!html.includes(" required"));
      assert(!html.includes(' min="'));
    },
  );

  it("renders native datetime-local fields", () => {
    const form = defineForm({
      fields: [
        { label: "When", name: "when", type: "datetime-local" },
      ] as const,
    });
    assertStringIncludes(
      form.render({ when: "2026-06-22T09:30" }),
      'type="datetime-local"',
    );
  });

  const formWithMessages = () =>
    defineForm({
      fields: [
        {
          invalidMessage: "Enter a whole amount.",
          label: "Amount",
          name: "amount",
          parse: (value: string) =>
            /^\d+$/.test(value) ? Number(value) : null,
          required: true,
          requiredMessage: "Enter an amount.",
          type: "money",
        },
      ] as const,
    });

  it("uses the schema message when a required value is missing", () => {
    const form = formWithMessages();
    expect(form.validate(new FormParams({ amount: "" }))).toEqual({
      error: "Enter an amount.",
      valid: false,
    });
  });

  it("uses the schema message when a parsed value is invalid", () => {
    const form = formWithMessages();
    expect(form.validate(new FormParams({ amount: "1.5" }))).toEqual({
      error: "Enter a whole amount.",
      valid: false,
    });
  });

  it("uses a default message when a non-empty value parses to null", () => {
    const form = defineForm({
      fields: [
        {
          label: "Amount",
          name: "amount",
          parse: () => null,
          type: "money",
        },
      ] as const,
    });

    expect(form.validate(new FormParams({ amount: "12" }))).toEqual({
      error: "Amount is invalid.",
      valid: false,
    });
  });

  it("rejects a non-finite parsed number", () => {
    const form = defineForm({
      fields: [
        {
          label: "Amount",
          name: "amount",
          parse: () => Number.NaN,
          type: "money",
        },
      ] as const,
    });

    expect(form.validate(new FormParams({ amount: "not-a-number" }))).toEqual({
      error: "Amount is invalid.",
      valid: false,
    });
  });

  it("validates and parses typed values", () => {
    const form = defineForm({
      fields: [
        {
          label: "Age",
          name: "age",
          parse: (value) => Number.parseInt(value, 10),
          required: true,
          type: "number",
        },
      ] as const,
    });

    const result = form.validate(new FormParams({ age: "25" }));
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.values.age).toBe(25);
  });

  it("render returns fields HTML", () => {
    const form = defineForm({
      fields: [
        { label: "Name", name: "name", required: true, type: "text" },
      ] as const,
    });

    const html = form.render({ name: "Alice" });
    expectIncludesAll(html, ["Alice", 'name="name"']);
  });

  it("field render returns single field HTML", () => {
    const form = defineForm({
      fields: [{ label: "Color", name: "color", type: "text" }] as const,
    });

    const html = form.renderField("color", "blue");
    assertStringIncludes(html, "blue");
  });

  it("returns an empty string for a blank optional text field", () => {
    const form = defineForm({
      fields: [{ label: "Note", name: "note", type: "text" }] as const,
    });

    const result = form.validate(new FormParams({ note: "" }));
    expect(result.valid).toBe(true);
    if (result.valid) {
      const note: string = result.values.note;
      expect(note).toBe("");
    }
  });

  it("returns an empty string for a blank optional datetime field", () => {
    const form = defineForm({
      fields: [{ label: "When", name: "when", type: "datetime" }] as const,
    });

    const result = form.validate(new FormParams({}));
    expect(result.valid).toBe(true);
    if (result.valid) {
      const when: string = result.values.when;
      expect(when).toBe("");
    }
  });

  it("returns an empty string for an unchecked checkbox group", () => {
    const form = defineForm({
      fields: [
        {
          label: "Updates",
          name: "updates",
          options: [{ label: "Email", value: "email" }],
          type: "checkbox-group",
        },
      ] as const,
    });

    const result = form.validate(new FormParams({}));
    expect(result.valid).toBe(true);
    if (result.valid) {
      const updates: string = result.values.updates;
      expect(updates).toBe("");
    }
  });

  it("optional select field normalizes empty string to null", () => {
    const form = defineForm({
      fields: [
        {
          label: "Date",
          name: "date",
          options: [{ label: "Select", value: "" }],
          type: "select",
        },
      ] as const,
    });

    const result = form.validate(new FormParams({ date: "" }));
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.values.date).toBeNull();
  });

  it("optional number field preserves numeric value", () => {
    const form = defineForm({
      fields: [
        {
          label: "Qty",
          name: "qty",
          type: "number",
        },
      ] as const,
    });

    const result = form.validate(new FormParams({ qty: "5" }));
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.values.qty).toBe(5);
  });

  it("optional number field preserves a zero value (not coerced to null)", () => {
    const form = defineForm({
      fields: [{ label: "Qty", name: "qty", type: "number" }] as const,
    });

    const result = form.validate(new FormParams({ qty: "0" }));
    expect(result.valid).toBe(true);
    // 0 is a real value: it must survive the `?? null` normalisation rather
    // than being treated as "missing" (which `|| null` would do).
    if (result.valid) expect(result.values.qty).toBe(0);
  });

  it("rejects trailing text in a number field", () => {
    const form = defineForm({
      fields: [{ label: "Quantity", name: "qty", type: "number" }] as const,
    });

    expect(form.validate(new FormParams({ qty: "5abc" }))).toEqual({
      error: "Quantity is invalid.",
      valid: false,
    });
  });

  it("preserves a decimal number instead of truncating it", () => {
    const form = defineForm({
      fields: [{ label: "Value", name: "value", type: "number" }] as const,
    });

    expect(form.validate(new FormParams({ value: "1.5" }))).toEqual({
      valid: true,
      values: { value: 1.5 },
    });
  });

  it("runs custom validate when provided", () => {
    const form = defineForm({
      fields: [
        { label: "Code", name: "code", required: true, type: "text" },
      ] as const,
      validate: (values) => (values.code === "secret" ? null : "Invalid code"),
    });

    const fail = form.validate(new FormParams({ code: "wrong" }));
    expect(fail.valid).toBe(false);
    if (!fail.valid) expect(fail.error).toBe("Invalid code");

    const pass = form.validate(new FormParams({ code: "secret" }));
    expect(pass.valid).toBe(true);
  });

  it("returns base validation error without running custom validate", () => {
    const form = defineForm({
      fields: [
        { label: "Name", name: "name", required: true, type: "text" },
      ] as const,
      validate: () => "should not run",
    });

    const result = form.validate(new FormParams({ name: "" }));
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.error).toBe("Name is required");
  });

  it("requires non-empty options for radio fields in defineForm", () => {
    expect(() =>
      defineForm({
        fields: [
          {
            label: "Mode",
            name: "mode",
            // @ts-expect-error Radio fields require at least one option.
            options: [],
            type: "radio",
          },
        ] as const,
      }),
    ).toThrow("Mode must define at least one option");
  });

  it("infers typed checkbox, radio, secret, and allowUnknown select values", () => {
    const form = defineForm({
      fields: [
        { label: "On", name: "on", type: "checkbox" },
        {
          label: "Mode",
          name: "mode",
          options: [
            { label: "A", value: "a" },
            { label: "B", value: "b" },
          ],
          required: true,
          type: "radio",
        },
        {
          allowUnknown: true,
          label: "Group",
          name: "group",
          options: [{ label: "One", value: "one" }],
          type: "select",
        },
        {
          label: "Key",
          maxlength: 20,
          name: "key",
          secret: true,
          type: "password",
        },
      ] as const,
    });
    const parsed = form.validate(
      new FormParams({ group: "other", key: "secret", mode: "b", on: "true" }),
    );
    expect(parsed).toEqual({
      valid: true,
      values: {
        group: "other",
        key: { action: "provided", value: "secret" },
        mode: "b",
        on: true,
      },
    });
  });
});
