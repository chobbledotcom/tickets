import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { range } from "#fp";
import { stateCell } from "#shared/fp-cells.ts";
import {
  attachBookingEmbeds,
  initBookingEmbeds,
} from "#src/ui/client/admin/booking-embeds.ts";
import { createDomInstaller, requireElement } from "#test-utils/happy-dom.ts";

const { installDom, cleanup } = createDomInstaller(["Event"]);

afterEach(async () => {
  Reflect.deleteProperty(globalThis, "iframeResize");
  await cleanup();
});

const flush = async (): Promise<void> => {
  for (const _ of range(0, 6)) await Promise.resolve();
};

const installResizeSpy = (targetWindow: object) => {
  const resized = stateCell<readonly string[]>([]);
  Object.defineProperty(targetWindow, "iframeResize", {
    configurable: true,
    value: (_options: unknown, target: HTMLElement) => {
      resized.write([
        ...resized.get(),
        target.getAttribute("data-booking-embed") ?? "",
      ]);
    },
    writable: true,
  });
  return resized;
};

describe("booking embeds client initializer", () => {
  it("does nothing on pages without booking embed iframes", () => {
    const window = installDom("<p>Plain page</p>");
    initBookingEmbeds();
    expect(
      window.document.querySelector('script[src*="iframe-resizer-parent"]'),
    ).toBeNull();
  });

  it("loads iframe-resizer-parent once and resizes every embed iframe", async () => {
    const window = installDom(
      '<script defer src="/admin.js?ts=42"></script>' +
        '<iframe data-booking-embed="first" src="/ticket/first?iframe=true"></iframe>' +
        '<iframe data-booking-embed="second" src="/ticket/second?iframe=true"></iframe>',
    );
    initBookingEmbeds();
    // Adding another embed while the script is still loading reuses the in-flight load.
    const third = window.document.createElement("iframe");
    third.setAttribute("data-booking-embed", "third");
    window.document.body.appendChild(third);
    attachBookingEmbeds(window.document);

    const scripts = window.document.querySelectorAll<HTMLScriptElement>(
      'script[src*="iframe-resizer-parent"]',
    );
    expect(scripts.length).toBe(1);
    expect(scripts[0]?.getAttribute("src")).toBe(
      "/iframe-resizer-parent.js?ts=42",
    );

    const resized = installResizeSpy(window);
    scripts[0]?.dispatchEvent(new window.Event("load"));
    await flush();

    expect(resized.get()).toEqual(["first", "second", "third"]);
  });

  it("handles script load failure gracefully and allows a later retry", async () => {
    const window = installDom(
      '<iframe data-booking-embed="first" src="/ticket/first?iframe=true"></iframe>',
    );
    initBookingEmbeds();
    const firstScript = requireElement<HTMLScriptElement>(
      window.document,
      'script[src*="iframe-resizer-parent"]',
    );
    firstScript.dispatchEvent(new window.Event("error"));
    await flush();

    // A second iframe added later retries loading the script.
    const second = window.document.createElement("iframe");
    second.setAttribute("data-booking-embed", "second");
    window.document.body.appendChild(second);
    attachBookingEmbeds(window.document);

    const scripts = window.document.querySelectorAll<HTMLScriptElement>(
      'script[src*="iframe-resizer-parent"]',
    );
    expect(scripts.length).toBe(2);
    const resized = installResizeSpy(window);
    scripts[1]?.dispatchEvent(new window.Event("load"));
    await flush();
    expect(resized.get()).toEqual(["second"]);
  });

  it("skips resizing an iframe that was disconnected before script load", async () => {
    const window = installDom(
      '<iframe data-booking-embed="gone" src="/ticket/gone?iframe=true"></iframe>' +
        '<iframe data-booking-embed="kept" src="/ticket/kept?iframe=true"></iframe>',
    );
    const gone = requireElement(
      window.document,
      'iframe[data-booking-embed="gone"]',
    );
    initBookingEmbeds();
    gone.remove();
    const resized = installResizeSpy(window);
    requireElement<HTMLScriptElement>(
      window.document,
      'script[src*="iframe-resizer-parent"]',
    ).dispatchEvent(new window.Event("load"));
    await flush();
    expect(resized.get()).toEqual(["kept"]);
  });

  it("resizes immediately when window.iframeResize is already loaded", async () => {
    const window = installDom(
      '<iframe data-booking-embed="ready" src="/ticket/ready?iframe=true"></iframe>',
    );
    const resized = installResizeSpy(window);
    initBookingEmbeds();
    await flush();
    expect(
      window.document.querySelector('script[src*="iframe-resizer-parent"]'),
    ).toBeNull();
    expect(resized.get()).toEqual(["ready"]);
  });

  it("applies custom aspect ratios to media embed wrappers", () => {
    const window = installDom(
      '<div class="media-embed" data-aspect-ratio="5/4" data-media-embed></div>',
    );
    initBookingEmbeds();
    const wrapper = requireElement<HTMLElement>(
      window.document,
      "[data-media-embed]",
    );
    expect(wrapper.style.aspectRatio).toBe("5 / 4");
  });
});
