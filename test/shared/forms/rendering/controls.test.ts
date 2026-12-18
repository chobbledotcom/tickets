import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { Field } from "#shared/forms/field.ts";
import { renderField } from "#shared/forms/rendering.tsx";

describe("renderField settings controls", () => {
  it("renders radio, checkbox, checkbox-group, hidden, step, and rows controls", () => {
    const options = [
      { label: "Light", value: "light" },
      { label: "Dark", value: "dark" },
    ] as const;

    expect(
      renderField({ label: "", name: "theme", options, type: "radio" }, "dark"),
    ).toBe(
      '<fieldset class="radios"><label><input name="theme" type="radio" value="light">Light</label><label><input checked name="theme" type="radio" value="dark">Dark</label></fieldset>',
    );
    expect(
      renderField(
        {
          beforeHtml: "<p>Pick</p>",
          hint: "Site-wide",
          label: "Theme",
          name: "theme",
          options,
          type: "radio",
        },
        "light",
      ),
    ).toBe(
      '<p>Pick</p><fieldset class="radios"><legend>Theme</legend><label><input checked name="theme" type="radio" value="light">Light</label><label><input name="theme" type="radio" value="dark">Dark</label><small>Site-wide</small></fieldset>',
    );

    const checkbox: Field = {
      beforeHtml: "<hr>",
      hint: "Optional",
      label: "Enable",
      labelClass: "checkbox",
      name: "on",
      type: "checkbox",
    };
    expect(renderField(checkbox, "true")).toBe(
      '<hr><label class="checkbox"><input checked name="on" type="checkbox" value="true"> Enable</label><small>Optional</small>',
    );
    expect(
      renderField({ label: "Enable", name: "on", type: "checkbox" }, ""),
    ).toBe(
      '<label><input name="on" type="checkbox" value="true"> Enable</label>',
    );
    expect(
      renderField(
        {
          checkedValue: "1",
          label: "Agree",
          name: "agree",
          required: true,
          type: "checkbox",
        },
        "1",
      ),
    ).toBe(
      '<label><input checked name="agree" required type="checkbox" value="1"> Agree<span aria-hidden="true" class="field-requirement">*</span><span class="visually-hidden">Required</span></label>',
    );
    expect(
      renderField(
        {
          label: "",
          name: "flag",
          options: [{ label: "Active", value: "1" }],
          type: "checkbox-group",
        },
        "1",
      ),
    ).toBe(
      '<fieldset><div class="checkboxes"><label><input type="checkbox" name="flag" value="1" checked> Active</label></div></fieldset>',
    );
    expect(
      renderField(
        { beforeHtml: "<!--h-->", label: "", name: "token", type: "hidden" },
        "v1",
      ),
    ).toBe('<!--h--><input name="token" type="hidden" value="v1">');
    expect(
      renderField({ label: "Fee", name: "fee", step: "0.1", type: "number" }),
    ).toBe('<label>Fee<input name="fee" step="0.1" type="number"></label>');
    expect(
      renderField({ label: "Key", name: "key", rows: 4, type: "textarea" }),
    ).toBe(
      '<label>Key<textarea maxlength="10240" name="key" rows="4"></textarea></label>',
    );
  });
});
