// effects: pure
/// <reference lib="dom" />

export interface DesktopWindowBindings {
  openWindow(url: string): Promise<void>;
}

const isDesktopBindings = (value: unknown): value is DesktopWindowBindings =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "openWindow") === "function";

const getDesktopBindings = (): DesktopWindowBindings | undefined => {
  const bindings = Reflect.get(globalThis, "bindings");
  return isDesktopBindings(bindings) ? bindings : undefined;
};

/** Open blank-target links through Deno Desktop when its binding exists. */
export const initDesktopWindowLinks = (
  bindings: DesktopWindowBindings | undefined = getDesktopBindings(),
): void => {
  if (!bindings) return;
  document.addEventListener("click", (event) => {
    if (event.defaultPrevented) return;
    const link =
      event.target instanceof window.Element
        ? event.target.closest<HTMLAnchorElement>('a[target="_blank"]')
        : null;
    if (!link) return;
    event.preventDefault();
    void bindings.openWindow(link.href);
  });
};
