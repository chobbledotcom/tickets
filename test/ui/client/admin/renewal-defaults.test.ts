import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { initRenewalDefaults } from "#src/ui/client/admin/renewal-defaults.ts";
import { setValueAndNotify } from "#src/ui/client/dom.ts";
import { createDomInstaller, requireElement } from "#test-utils/happy-dom.ts";

describe("Hidden listing default", () => {
  const dom = createDomInstaller();
  afterEach(() => dom.cleanup());

  it("does not hide the checkbox for a retained renewal period", () => {
    const window = dom.installDom(`
      <form class="listing-form--default-hidden">
        <input name="monthsPerUnit" type="number" value="12">
      </form>`);
    const months = requireElement<HTMLInputElement>(
      window.document,
      'input[name="monthsPerUnit"]',
    );
    initRenewalDefaults();
    const isZero = () => months.hasAttribute("data-zero-renewal-months");
    expect(isZero()).toBe(false);

    setValueAndNotify(months, "");
    expect(isZero()).toBe(true);

    setValueAndNotify(months, "6");
    expect(isZero()).toBe(false);
  });
});
