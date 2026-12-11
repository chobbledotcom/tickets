import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import {
  type DesktopWindowConstructor,
  enableDesktopWindows,
  requireDesktopWindow,
} from "#src/desktop/windows.ts";

const makeWindowTracker = () => {
  const created = spy(
    (_options: Record<string, number | string> | undefined) => {},
  );
  const bindings = spy((_index: number, _handler: (url: string) => void) => {});
  const navigated = spy((_index: number, _url: string) => {});
  const FakeWindow: DesktopWindowConstructor = class {
    readonly #index = created.calls.length;

    constructor(options?: Record<string, number | string>) {
      created(options);
    }

    bind(_name: "openWindow", handler: (url: string) => void): void {
      bindings(this.#index, handler);
    }

    navigate(url: string): void {
      navigated(this.#index, url);
    }
  };
  const openFrom = (index: number, url: string): void => {
    const entry = bindings.calls.find((call) => call.args[0] === index);
    entry?.args[1](url);
  };
  return { created, FakeWindow, navigated, openFrom };
};

describe("desktop windows", () => {
  it("reads BrowserWindow from the runtime and rejects missing runtimes", () => {
    const { FakeWindow } = makeWindowTracker();

    expect(requireDesktopWindow({ BrowserWindow: FakeWindow })).toBe(
      FakeWindow,
    );
    expect(() => requireDesktopWindow({})).toThrow(
      "Deno.BrowserWindow requires the desktop runtime",
    );
    expect(() => requireDesktopWindow({ BrowserWindow: "nope" })).toThrow(
      "Deno.BrowserWindow requires the desktop runtime",
    );
  });

  it("titles the startup window and opens web links in bound child windows", () => {
    const { FakeWindow, created, navigated, openFrom } = makeWindowTracker();
    enableDesktopWindows(FakeWindow);

    openFrom(0, "https://example.com/tickets");
    openFrom(1, "http://127.0.0.1/admin");

    expect(created.calls.map((call) => call.args[0])).toEqual([
      { height: 800, title: "Tickets", width: 1280 },
      undefined,
      undefined,
    ]);
    expect(navigated.calls.map((call) => call.args)).toEqual([
      [1, "https://example.com/tickets"],
      [2, "http://127.0.0.1/admin"],
    ]);
  });

  it("rejects addresses outside http and https without opening a window", () => {
    const { FakeWindow, created, openFrom } = makeWindowTracker();
    enableDesktopWindows(FakeWindow);

    expect(() => openFrom(0, "javascript:alert(1)")).toThrow(
      "Cannot open desktop window for URL: javascript:alert(1)",
    );
    expect(() => openFrom(0, "not a url")).toThrow(
      "Cannot open desktop window for URL: not a url",
    );
    expect(created.calls).toHaveLength(1);
  });
});
