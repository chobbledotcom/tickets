import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { initPrintTriggers } from "#src/ui/client/admin/print-trigger.ts";
import { createDomInstaller } from "#test-utils/happy-dom.ts";

const dom = createDomInstaller(["MouseEvent"]);

describe("admin print trigger", () => {
  afterEach(dom.cleanup);

  it("opens the browser print dialog when a print trigger button is clicked", () => {
    const window = dom.installDom(
      '<button data-print-trigger type="button">Print</button>',
    );
    const printSpy = spy(() => {});
    Object.defineProperty(window, "print", {
      configurable: true,
      value: printSpy,
    });
    initPrintTriggers();

    window.document
      .querySelector("button")
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

    expect(printSpy.calls).toHaveLength(1);
  });
});
