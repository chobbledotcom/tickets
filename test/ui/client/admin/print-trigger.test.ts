import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { initPrintTriggers } from "#src/ui/client/admin/print-trigger.ts";
import { createDomInstaller } from "#test-utils/happy-dom.ts";

const dom = createDomInstaller(["Element", "MouseEvent"]);

describe("admin print trigger", () => {
  afterEach(dom.cleanup);

  it("opens the browser print dialog for initial and dynamic print triggers only", () => {
    const window = dom.installDom(
      '<button id="plain" type="button">Other</button><button id="first" data-print-trigger type="button">Print</button>',
    );
    const printSpy = spy(() => {});
    Object.defineProperty(window, "print", {
      configurable: true,
      value: printSpy,
    });
    initPrintTriggers();

    window.document
      .querySelector("#plain")
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    expect(printSpy.calls).toHaveLength(0);

    window.document
      .querySelector("#first")
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    expect(printSpy.calls).toHaveLength(1);

    const dynamic = window.document.createElement("button");
    dynamic.setAttribute("data-print-trigger", "");
    window.document.body.appendChild(dynamic);
    dynamic.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    expect(printSpy.calls).toHaveLength(2);
  });
});
