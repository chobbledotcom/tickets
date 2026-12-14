import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { Field } from "#shared/forms/field.ts";
import { renderField } from "#shared/forms/rendering.tsx";

describe("renderField radio, checkbox, and hidden controls", () => {
  it("renders a radio fieldset with and without a legend", () => {
    const options = [
      { label: "Light", value: "light" },
      { label: "Dark", value: "dark" },
    ] as const;

    const bare: Field = {
      label: "",
      name: "theme",
      options,
      type: "radio",
    };
    expect(renderField(bare, "dark")).toBe(
      '<fieldset class="radios"><label><input name="theme" type="radio" value="light">Light</label><label><input checked name="theme" type="radio" value="dark">Dark</label></fieldset>',
    );

    const titled: Field = {
      beforeHtml: "<p>Pick</p>",
      hint: "Applies everywhere",
      label: "Theme",
      name: "theme",
      options,
      type: "radio",
    };
    expect(renderField(titled, "light")).toBe(
      '<p>Pick</p><fieldset class="radios"><legend>Theme</legend><label><input checked name="theme" type="radio" value="light">Light</label><label><input name="theme" type="radio" value="dark">Dark</label><small>Applies everywhere</small></fieldset>',
    );
  });

  it("renders a single checkbox with optional class and hints", () => {
    const plain: Field = {
      label: "Enable feeds",
      name: "feeds",
      type: "checkbox",
    };
    expect(renderField(plain, "true")).toBe(
      '<label><input checked name="feeds" type="checkbox" value="true"> Enable feeds</label>',
    );
    expect(renderField(plain, "")).toBe(
      '<label><input name="feeds" type="checkbox" value="true"> Enable feeds</label>',
    );

    const styled: Field = {
      beforeHtml: "<hr>",
      hint: "Optional",
      label: "Underline links",
      labelClass: "checkbox",
      name: "underline",
      type: "checkbox",
    };
    expect(renderField(styled, "true")).toBe(
      '<hr><label class="checkbox"><input checked name="underline" type="checkbox" value="true"> Underline links</label><small>Optional</small>',
    );
  });

  it("omits the legend on a checkbox-group with an empty label", () => {
    const bareGroup: Field = {
      label: "",
      name: "flag",
      options: [{ label: "Active", value: "1" }],
      type: "checkbox-group",
    };
    expect(renderField(bareGroup, "1")).toBe(
      '<fieldset><div class="checkboxes"><label><input type="checkbox" name="flag" value="1" checked> Active</label></div></fieldset>',
    );
  });

  it("renders a hidden input field", () => {
    const hidden: Field = { label: "", name: "expected", type: "hidden" };
    expect(renderField(hidden, "v1")).toBe(
      '<label><input name="expected" type="hidden" value="v1"></label>',
    );
  });
});
