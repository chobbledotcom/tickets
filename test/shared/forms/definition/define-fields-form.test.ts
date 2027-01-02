import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { resetI18nForTest, t } from "#i18n";
import { FormParams } from "#shared/forms/data.ts";
import { defineFieldsForm, type FormValues } from "#shared/forms/definition.ts";
import { withEnv } from "#test-utils/env.ts";

describe("defineFieldsForm", () => {
  const getLabelForm = defineFieldsForm(
    () => [{ label: t("common.name"), name: "name", type: "text" }] as const,
  );

  it("builds a fresh form whose labels follow the active request", () => {
    const labelWith = (replacement: string): string => {
      using _env = withEnv({ I18N_REPLACEMENTS: `name|${replacement}` });
      resetI18nForTest();
      return getLabelForm().render();
    };
    try {
      assertStringIncludes(labelWith("Nickname"), "Nickname");
    } finally {
      resetI18nForTest();
    }
    assertStringIncludes(getLabelForm().render(), "Name");
  });

  it("passes the caller's arguments through to the fields builder", () => {
    const getViewForm = defineFieldsForm(
      (count: number) =>
        [
          { label: `Visitors ${count}`, name: "count", type: "number" },
        ] as const,
    );
    assertStringIncludes(getViewForm(3).render(), "Visitors 3");
  });

  it("keeps optional numbers and choices nullable despite display defaults", () => {
    const choice = {
      defaultValue: "pay",
      label: "Action",
      options: [{ label: "Pay", value: "pay" }],
    } as const;
    const getForm = defineFieldsForm(
      () =>
        [
          { ...choice, name: "action", type: "select" },
          { ...choice, name: "method", type: "radio" },
          { defaultValue: "2", label: "Count", name: "count", type: "number" },
        ] as const,
    );
    const form = getForm();
    const values: FormValues<typeof getForm> = {
      action: null,
      count: null,
      method: null,
    };
    for (const data of ["", "action=&method=&count="]) {
      expect(form.validate(new FormParams(data))).toEqual({
        valid: true,
        values,
      });
    }
  });

  it("keeps the field types the FormValues type reads", () => {
    const getAgeForm = defineFieldsForm(
      () =>
        [
          {
            label: "Age",
            name: "age",
            parse: (value: string) => Number(value),
            required: true,
            type: "number",
          },
        ] as const,
    );
    type AgeValues = FormValues<typeof getAgeForm>;
    const readAge = (values: AgeValues): number => values.age;

    const result = getAgeForm().validate(new FormParams({ age: "25" }));
    expect(result.valid).toBe(true);
    if (result.valid) expect(readAge(result.values)).toBe(25);
  });

  it("infers checkbox, secret, radio, and parsed select values in FormValues", () => {
    const getControlForm = defineFieldsForm(
      () =>
        [
          { label: "Enabled", name: "enabled", type: "checkbox" },
          {
            label: "API key",
            name: "apiKey",
            secret: true,
            type: "password",
          },
          {
            label: "Theme",
            name: "theme",
            options: [
              { label: "Light", value: "light" },
              { label: "Dark", value: "dark" },
            ],
            required: true,
            type: "radio",
          },
          {
            label: "Group by",
            name: "groupBy",
            options: [{ label: "Listings", value: "listings" }],
            parse: () => "listings" as const,
            type: "select",
          },
        ] as const,
    );
    type ControlValues = FormValues<typeof getControlForm>;
    const summarise = (values: ControlValues) => ({
      apiKeyAction: values.apiKey.action,
      enabled: values.enabled,
      groupBy: values.groupBy,
      theme: values.theme,
    });

    const result = getControlForm().validate(
      new FormParams({
        apiKey: "secret-123",
        enabled: "true",
        groupBy: "other",
        theme: "dark",
      }),
    );
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(summarise(result.values)).toEqual({
        apiKeyAction: "provided",
        enabled: true,
        groupBy: "listings",
        theme: "dark",
      });
    }
  });
});
