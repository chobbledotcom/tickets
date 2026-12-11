import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { initDesktopWindowLinks } from "#src/ui/client/admin/desktop-window-links.ts";
import { createDomInstaller } from "#test-utils/happy-dom.ts";

const dom = createDomInstaller(["MouseEvent"]);

const withGlobalBindings = (value: unknown, run: () => void): void => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "bindings");
  Object.defineProperty(globalThis, "bindings", {
    configurable: true,
    value,
    writable: true,
  });
  try {
    run();
  } finally {
    if (previous) {
      Object.defineProperty(globalThis, "bindings", previous);
    } else {
      Reflect.deleteProperty(globalThis, "bindings");
    }
  }
};

describe("desktop window links", () => {
  afterEach(dom.cleanup);

  it("opens a blank-target link through the global desktop binding", () => {
    const window = dom.installDom(
      '<a href="/admin/help" target="_blank"><span>Help</span></a>',
    );
    const openWindow = spy((_url: string) => Promise.resolve());
    withGlobalBindings({ openWindow }, () => {
      initDesktopWindowLinks();
    });
    const event = new window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    });

    window.document.querySelector("span")?.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(openWindow.calls.map((call) => call.args)).toEqual([
      ["https://admin.test/admin/help"],
    ]);
  });

  it("does nothing when global desktop bindings are missing or invalid", () => {
    const window = dom.installDom(
      '<a href="/admin/help" target="_blank">Help</a>',
    );
    withGlobalBindings(undefined, () => {
      initDesktopWindowLinks();
    });
    withGlobalBindings(null, () => {
      initDesktopWindowLinks();
    });
    withGlobalBindings({ openWindow: "invalid" }, () => {
      initDesktopWindowLinks();
    });
    const event = new window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    });

    window.document.querySelector("a")?.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
  });

  it("leaves ordinary links and non-element click targets to the webview", () => {
    const window = dom.installDom('<a href="/admin">Admin</a>');
    const openWindow = spy((_url: string) => Promise.resolve());
    initDesktopWindowLinks({ openWindow });
    const linkEvent = new window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    });
    const docEvent = new window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    });

    window.document.querySelector("a")?.dispatchEvent(linkEvent);
    window.document.dispatchEvent(docEvent);

    expect(linkEvent.defaultPrevented).toBe(false);
    expect(docEvent.defaultPrevented).toBe(false);
    expect(openWindow.calls).toHaveLength(0);
  });

  it("respects a link handler that already prevented the click", () => {
    const window = dom.installDom('<a href="/pay" target="_blank">Pay</a>');
    const openWindow = spy((_url: string) => Promise.resolve());
    initDesktopWindowLinks({ openWindow });
    const link = window.document.querySelector("a");
    link?.addEventListener("click", (event) => event.preventDefault());
    const event = new window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    });

    link?.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(openWindow.calls).toHaveLength(0);
  });
});
