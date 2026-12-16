// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { navigateTo } from "#src/ui/client/dom.ts";

/** Navigate to selected option value on change. */
export const initNavSelect = (): void => {
  for (const el of document.querySelectorAll<HTMLSelectElement>(
    "[data-nav-select]",
  )) {
    el.addEventListener("change", () => {
      navigateTo(el.value);
    });
  }
};
