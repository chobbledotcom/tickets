import { assert, assertStringIncludes } from "@std/assert";
import { describe, it } from "@std/testing/bdd";
import { ConfirmForm } from "#templates/components/admin-save-forms.tsx";
import { expectIncludesAll } from "#test-utils/assertions.ts";

describe("ConfirmForm", () => {
  it("defaults to danger styling", () => {
    const html = String(
      ConfirmForm({
        action: "/x",
        buttonText: "Delete",
        label: "L",
        legend: "Delete item",
        name: "n",
      }),
    );
    expectIncludesAll(html, [
      "<legend>Delete item</legend>",
      'class="danger"',
      // A danger confirm carries the bin icon; a safe confirm the check icon.
      "#trash-2",
    ]);
    assert(!html.includes("#check"));
  });

  it("gives a non-danger confirm the check icon", () => {
    const html = String(
      ConfirmForm({
        action: "/x",
        buttonText: "OK",
        confirmName: false,
        danger: false,
        legend: "Confirm",
      }),
    );
    assertStringIncludes(html, "#check");
    assert(!html.includes("#trash-2"));
    assert(!html.includes('class="danger"'));
  });

  it("renders the confirm_identifier input by default", () => {
    const html = String(
      ConfirmForm({
        action: "/x",
        buttonText: "Delete",
        label: "L",
        legend: "Delete item",
        name: "n",
      }),
    );
    expectIncludesAll(html, [
      'name="confirmIdentifier"',
      // The typed-name box must not offer or remember completions.
      '<input autocomplete="off" name="confirmIdentifier"',
      'type="text"',
    ]);
  });

  it("omits the confirm input when confirmName is false", () => {
    const html = String(
      ConfirmForm({
        action: "/x",
        buttonText: "OK",
        confirmName: false,
        legend: "Confirm",
      }),
    );
    assert(!html.includes('name="confirmIdentifier"'));
  });

  it("wraps children in a prose div", () => {
    const html = String(
      ConfirmForm({
        action: "/x",
        buttonText: "OK",
        children: "Warning text",
        confirmName: false,
        legend: "Confirm",
      }),
    );
    expectIncludesAll(html, ['class="prose"', "Warning text"]);
  });

  it("renders a hidden return_url input when returnUrl is given", () => {
    const html = String(
      ConfirmForm({
        action: "/x",
        buttonText: "OK",
        confirmName: false,
        legend: "Confirm",
        returnUrl: "/back",
      }),
    );
    expectIncludesAll(html, ['name="returnUrl"', 'value="/back"']);
  });

  it("renders the form with the given id", () => {
    const html = String(
      ConfirmForm({
        action: "/x",
        buttonText: "OK",
        confirmName: false,
        id: "restore-confirm",
        legend: "Confirm",
      }),
    );
    assertStringIncludes(html, 'id="restore-confirm"');
  });

  it("renders hidden inputs for each hiddenFields entry", () => {
    const html = String(
      ConfirmForm({
        action: "/x",
        buttonText: "OK",
        confirmName: false,
        hiddenFields: { foo: "bar" },
        legend: "Confirm",
      }),
    );
    expectIncludesAll(html, ['name="foo"', 'value="bar"']);
  });
});
