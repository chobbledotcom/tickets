// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { enhanceAll } from "#src/ui/client/dom.ts";

/** Auto-select input contents when clicked. */
export const initSelectOnClick = enhanceAll<HTMLInputElement>(
  "[data-select-on-click]",
  (el) => {
    el.addEventListener("click", () => el.select());
  },
);
