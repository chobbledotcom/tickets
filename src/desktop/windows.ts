// effects: pure
import { isWebAddress } from "#shared/validation/web-address.ts";

export interface DesktopWindow {
  bind(name: "openWindow", binding: (url: string) => void): void;
  navigate(url: string): void;
}

export interface DesktopWindowConstructor {
  new (options?: Record<string, number | string>): DesktopWindow;
}

const MAIN_WINDOW_OPTIONS: Record<string, number | string> = {
  height: 800,
  title: "Tickets",
  width: 1280,
};

const webWindowUrl = (rawUrl: string): string => {
  if (!isWebAddress(rawUrl)) {
    throw new Error(`Cannot open desktop window for URL: ${rawUrl}`);
  }
  return new URL(rawUrl).toString();
};

const isWindowConstructor = (
  value: unknown,
): value is DesktopWindowConstructor => typeof value === "function";

/** Read Deno.BrowserWindow and fail loudly outside the desktop runtime. */
export const requireDesktopWindow = (
  runtime: object,
): DesktopWindowConstructor => {
  const ctor = Reflect.get(runtime, "BrowserWindow");
  if (!isWindowConstructor(ctor)) {
    throw new Error("Deno.BrowserWindow requires the desktop runtime");
  }
  return ctor;
};

/** Bind the startup window and every child to open links in native windows. */
export const enableDesktopWindows = (
  Window: DesktopWindowConstructor,
): void => {
  const bindWindow = (window: DesktopWindow): void => {
    window.bind("openWindow", (rawUrl) => {
      const url = webWindowUrl(rawUrl);
      const child = new Window();
      // recursion-ignore: attaches callback for future user click events
      bindWindow(child);
      child.navigate(url);
    });
  };

  bindWindow(new Window(MAIN_WINDOW_OPTIONS));
};
