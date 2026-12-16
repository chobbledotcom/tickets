// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { enhanceAll, navigateTo } from "#src/ui/client/dom.ts";

/** Navigate to selected option value on change. */
export const initNavSelect = enhanceAll<HTMLSelectElement>(
  "[data-nav-select]",
  (el) => {
    el.addEventListener("change", () => {
      navigateTo(el.value);
    });
  },
);
