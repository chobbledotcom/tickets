import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { RadioOption } from "#templates/components/radio-option.tsx";

describe("RadioOption", () => {
  it("labels a radio input with its children", () => {
    const html = String(
      <RadioOption checked={false} name="theme" value="dark">
        Dark
      </RadioOption>,
    );

    expect(html).toBe(
      '<label><input name="theme" type="radio" value="dark">Dark</label>',
    );
  });

  it("marks the chosen option checked", () => {
    const html = String(
      <RadioOption checked name="theme" value="light">
        Light
      </RadioOption>,
    );

    assertStringIncludes(html, "checked");
  });

  it("switches the input off when disabled", () => {
    const html = String(
      <RadioOption checked={false} disabled name="theme" value="light">
        Light
      </RadioOption>,
    );

    assertStringIncludes(html, "disabled");
  });

  it("leaves the input on when not disabled", () => {
    const html = String(
      <RadioOption checked={false} disabled={false} name="theme" value="light">
        Light
      </RadioOption>,
    );

    assert(!html.includes("disabled"));
  });
});
