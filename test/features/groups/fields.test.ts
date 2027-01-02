import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  getDuplicateGroupForm,
  groupForms,
} from "#features/groups/form-fields.ts";
import { FormParams } from "#shared/forms/data.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";

const en = await allEnglishMessages();

describe("group fields", () => {
  it("the create form has every field in order, with no slug", () => {
    const form = groupForms.create();
    expect(form.fields.map((f) => f.name)).toEqual([
      "name",
      "description",
      "maxAttendees",
      "termsAndConditions",
      "hidden",
      "isPackage",
      "hidePackageListings",
      "scanChecksInAllListings",
      "showHiddenListings",
    ]);
  });

  it("the edit form is the create form with the slug in second place", () => {
    const form = groupForms.edit();
    expect(form.fields.map((f) => f.name)).toEqual([
      "name",
      "slug",
      "description",
      "maxAttendees",
      "termsAndConditions",
      "hidden",
      "isPackage",
      "hidePackageListings",
      "scanChecksInAllListings",
      "showHiddenListings",
    ]);
  });

  it("the name is required text and max attendees is a number box", () => {
    const form = groupForms.create();
    expect(form.fields[0]).toMatchObject({
      name: "name",
      required: true,
      type: "text",
    });
    expect(form.fields[2]).toMatchObject({
      defaultValue: "0",
      name: "maxAttendees",
      required: true,
      type: "number",
    });
  });

  it("refuses a blank max attendees box instead of reading it as 0", () => {
    const form = groupForms.create();
    const blank = new FormParams({
      description: "",
      maxAttendees: "",
      name: "Example group",
    });
    expect(form.validate(blank)).toEqual({
      error: "Max quantity is required",
      valid: false,
    });
    const zero = new FormParams({
      description: "",
      maxAttendees: "0",
      name: "Example group",
    });
    expect(form.validate(zero).valid).toBe(true);
  });

  it("the package checkboxes each offer exactly one tick worth 1", () => {
    const form = groupForms.create();
    const isPackage = form.fields.find((f) => f.name === "isPackage");
    const hideListings = form.fields.find(
      (f) => f.name === "hidePackageListings",
    );
    const showHidden = form.fields.find((f) => f.name === "showHiddenListings");
    expect(isPackage).toMatchObject({
      options: [{ label: "Sell this group as a package", value: "1" }],
      type: "checkbox-group",
    });
    expect(hideListings).toMatchObject({
      options: [{ value: "1" }],
      type: "checkbox-group",
    });
    expect(showHidden).toMatchObject({
      options: [
        { label: "Show hidden listings on this group's checkout page" },
      ],
    });
  });

  it("terms are a markdown textarea that rejects only over-long text", () => {
    const form = groupForms.create();
    const terms = form.fields.find((f) => f.name === "termsAndConditions");
    expect(terms).toMatchObject({
      markdown: true,
      maxlength: MAX_TEXTAREA_LENGTH,
      type: "textarea",
    });
    const validate = (terms as { validate: (v: string) => string | null })
      .validate;
    expect(validate("fine")).toBeNull();
    expect(validate("a".repeat(MAX_TEXTAREA_LENGTH))).toBeNull();
    assertStringIncludes(
      validate("a".repeat(MAX_TEXTAREA_LENGTH + 1)) ?? "",
      String(MAX_TEXTAREA_LENGTH),
    );
  });

  it("duplicate group form requires newName, keeps raw spaces, and validates dates", () => {
    const form = getDuplicateGroupForm();
    expect(
      form.fields.map(({ label, name, type }) => ({ label, name, type })),
    ).toEqual([
      {
        label: en["group_actions.form_new_group_name"],
        name: "newName",
        type: "text",
      },
      {
        label: en["group_actions.form_find_in_names"],
        name: "nameFind",
        type: "text",
      },
      {
        label: en["group_actions.form_replace_with"],
        name: "nameReplace",
        type: "text",
      },
      {
        label: en["group_actions.form_reference_date"],
        name: "dateFind",
        type: "date",
      },
      {
        label: en["group_actions.form_target_date"],
        name: "dateReplace",
        type: "date",
      },
    ]);
    expect(form.validate(new FormParams({ newName: "   " }))).toEqual({
      error: en["group_actions.new_name_required"],
      valid: false,
    });
    expect(
      form.validate(
        new FormParams({
          nameFind: "x".repeat(MAX_INPUT_LENGTH + 1),
          newName: "Copied Group",
        }),
      ),
    ).toEqual({
      error: `${en["group_actions.form_find_in_names"]} must be ${MAX_INPUT_LENGTH} characters or fewer`,
      valid: false,
    });
    expect(
      form.validate(
        new FormParams({
          dateFind: "2026-02-30",
          newName: "Copied Group",
        }),
      ),
    ).toEqual({
      error: en["fields.validation.date"],
      valid: false,
    });
    expect(
      form.validate(
        new FormParams({
          dateFind: "2026-01-01",
          dateReplace: "2026-01-08",
          nameFind: " Old ",
          nameReplace: " New ",
          newName: "Copied Group",
        }),
      ),
    ).toEqual({
      valid: true,
      values: {
        dateFind: "2026-01-01",
        dateReplace: "2026-01-08",
        nameFind: " Old ",
        nameReplace: " New ",
        newName: "Copied Group",
      },
    });
  });
});
