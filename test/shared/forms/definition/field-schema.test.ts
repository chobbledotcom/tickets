import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { ensureMessageGroups } from "#i18n";
import { FormParams } from "#shared/form-data.ts";
import { defineForm, type FormValues } from "#shared/forms/definition.ts";
import type { Field } from "#shared/forms/field.ts";
import { renderField } from "#shared/forms/rendering.tsx";

const singleActionSelect = (invalidMessage?: string) =>
  defineForm({
    fields: [
      {
        ...(invalidMessage === undefined ? {} : { invalidMessage }),
        label: "Action",
        name: "action",
        options: [{ label: "Pay", value: "pay" }],
        type: "select",
      },
    ] as const,
  });

describe("form field schema", () => {
  beforeAll(() => ensureMessageGroups(["validation"]));

  it("renders select option hints from the field schema", () => {
    const form = defineForm({
      fields: [
        {
          label: "Action",
          name: "action",
          options: [
            { hint: "Use cash.", label: "Payment", value: "pay" },
            { label: "Charge", value: "charge" },
          ],
          type: "select",
        },
      ] as const,
    });
    const html = form.render();
    assertStringIncludes(html, "<strong>Payment:</strong> Use cash.");
    assert(!html.includes("<strong>Charge:</strong>"));
  });

  it("rejects a select value outside its declared options", () => {
    const form = defineForm({
      fields: [
        {
          invalidMessage: "Choose a listed action.",
          label: "Action",
          name: "action",
          options: [
            { label: "Pay", value: "pay" },
            { label: "Charge", value: "charge" },
          ],
          type: "select",
        },
      ] as const,
    });

    expect(form.validate(new FormParams({ action: "refund" }))).toEqual({
      error: "Choose a listed action.",
      valid: false,
    });
  });

  it("uses the shared invalid message when a choice has no custom message", () => {
    const form = singleActionSelect();

    expect(form.validate(new FormParams({ action: "refund" }))).toEqual({
      error: "Action is invalid.",
      valid: false,
    });
  });

  it("derives a select value union from its options", () => {
    const form = defineForm({
      fields: [
        {
          label: "Action",
          name: "action",
          options: [
            { label: "Pay", value: "pay" },
            { label: "Charge", value: "charge" },
          ],
          type: "select",
        },
      ] as const,
    });

    const result = form.validate(new FormParams({ action: "pay" }));
    expect(result.valid).toBe(true);
    if (result.valid) {
      const action: "pay" | "charge" | null = result.values.action;
      expect(action).toBe("pay");
    }
  });

  it("normalizes an empty select value to null", () => {
    const form = singleActionSelect();

    expect(form.validate(new FormParams())).toEqual({
      valid: true,
      values: { action: null },
    });
  });

  const acceptField = (_field: Field): void => {};

  it("limits masked secrets to controls with a single secret parser", () => {
    const key = { label: "Key", name: "key", secret: true } as const;
    const password = { ...key, type: "password" } as const satisfies Field;
    // @ts-expect-error A numeric control cannot keep a masked value.
    acceptField({ ...key, type: "number" });
    // @ts-expect-error A secret cannot replace the secret parser.
    acceptField({ ...password, parse: Number });
    // @ts-expect-error A secret has no default to expose in the page.
    acceptField({ ...password, defaultValue: "exposed" });
    // @ts-expect-error A secret cannot appear in the Markdown preview.
    acceptField({ ...key, markdown: true, type: "textarea" });
    // @ts-expect-error A secret cannot opt out of trimming.
    acceptField({ ...password, raw: true });
    expect(renderField(password)).not.toContain("value=");
  });

  it("requires options when declaring a select field", () => {
    // @ts-expect-error A select without options is not a valid Field.
    acceptField({ label: "Action", name: "action", type: "select" });
    acceptField({
      label: "Action",
      name: "action",
      // @ts-expect-error A select must offer at least one option.
      options: [],
      type: "select",
    });
    const valid = {
      label: "Action",
      name: "action",
      options: [{ label: "Pay", value: "pay" }],
      type: "select",
    } as const satisfies Field;
    assertStringIncludes(renderField(valid), "<select");
  });

  it("throws when defining a select with an empty option list", () => {
    const defineEmptySelect = () =>
      defineForm({
        fields: [
          JSON.parse(
            '{"label":"Action","name":"action","options":[],"type":"select"}',
          ),
        ] as const,
      });

    expect(defineEmptySelect).toThrow("Action must define at least one option");
  });

  it("rejects checkbox choices submitted as one comma-separated token", () => {
    const form = defineForm({
      fields: [
        {
          label: "Days",
          name: "days",
          options: [
            { label: "Monday", value: "Monday" },
            { label: "Wednesday", value: "Wednesday" },
          ],
          type: "checkbox-group",
        },
      ] as const,
    });

    expect(
      form.validate(new FormParams({ days: "Monday, Wednesday" })),
    ).toEqual({
      error: "Days is invalid.",
      valid: false,
    });
  });

  it("rejects ambiguous checkbox option values when defining a form", () => {
    for (const value of ["one,two", "", " padded "]) {
      expect(() =>
        defineForm({
          fields: [
            {
              label: "Tags",
              name: "tags",
              options: [{ label: "Tag", value }],
              type: "checkbox-group",
            },
          ] as const,
        }),
      ).toThrow(
        "Tags checkbox option values must be trimmed, non-empty, and contain no commas",
      );
    }
  });

  it("rejects empty tokens in comma-separated checkbox choices", () => {
    const form = defineForm({
      fields: [
        {
          label: "Tags",
          name: "tags",
          options: [
            { label: "One", value: "one" },
            { label: "Two", value: "two" },
          ],
          type: "checkbox-group",
        },
      ] as const,
    });

    expect(form.validate(new FormParams({ tags: "one,,two" }))).toEqual({
      error: "Tags is invalid.",
      valid: false,
    });
  });

  it("renders fields by their typed section id", () => {
    const form = defineForm({
      fields: [
        { label: "Name", name: "name", section: "main", type: "text" },
        { label: "Summary", name: "summary", type: "text" },
        {
          label: "Private",
          name: "private",
          section: "advanced",
          type: "text",
          visible: false,
        },
      ] as const,
    });
    const rejectUnknownSection = () => {
      // @ts-expect-error Section ids come from the field declarations.
      form.section("missing");
    };

    assertStringIncludes(form.section("main"), 'name="name"');
    assert(!form.section("main").includes('name="summary"'));
    assert(!form.section("advanced").includes('name="private"'));
    expect(rejectUnknownSection).toThrow("Unknown section: missing");
  });

  it("only promises values for boxes that the form always shows", () => {
    const makeForm = (visible: boolean) =>
      defineForm({
        fields: [
          { label: "Name", name: "name", type: "text" },
          { label: "Note", name: "note", type: "text", visible },
          { label: "Key", name: "key", type: "text", visible: false },
        ] as const,
      });
    type Values = FormValues<typeof makeForm>;
    const omitted: Exclude<"key", keyof Values> = "key";
    const submission = new FormParams({
      [omitted]: "no",
      name: "Ada",
      note: "Hi",
    });
    const hidden: Values = { name: "Ada" };
    const shown: Values = { ...hidden, note: "Hi" };
    for (const [visible, values] of [
      [false, hidden],
      [true, shown],
    ] as const) {
      const result = makeForm(visible).validate(submission);
      expect(result).toEqual({ valid: true, values });
      if (result.valid) {
        const name: string = result.values.name;
        expect(name).toBe("Ada");
      }
    }
  });

  it("renders an omitted field value as blank", () => {
    const form = defineForm({
      fields: [{ label: "Name", name: "name", type: "text" }] as const,
    });

    assert(!form.render().includes("value="));
  });
});
