import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { addressFormHtml } from "#test-utils/address-lookup-dom.ts";
import { createDomInstaller, requireElement } from "#test-utils/happy-dom.ts";

describe("address-lookup DOM fixtures", () => {
  const { installDom, cleanup } = createDomInstaller(["Event"]);
  afterEach(cleanup);

  it("the form holds the panel, the textarea, and anything extra", () => {
    installDom(addressFormHtml('<input name="lat">'));
    const form = requireElement<HTMLFormElement>(document, "form");
    expect(
      requireElement<HTMLElement>(form, "[data-address-lookup]").hidden,
    ).toBe(true);
    expect(
      requireElement<HTMLTextAreaElement>(form, 'textarea[name="address"]')
        .form,
    ).toBe(form);
    expect(
      requireElement<HTMLInputElement>(form, 'input[name="lat"]').form,
    ).toBe(form);
  });
});
